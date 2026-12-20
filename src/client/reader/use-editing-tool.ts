import { useState } from "react";
import type { AnnotationTool } from "../annotations/annotation-overlay";
import { shapeTools } from "../annotations/shape-tools";

export const entryToolModes = ["text", "ink", "highlighter", "last"] as const;
export type EntryToolMode = typeof entryToolModes[number];
const rememberedTools = ["select", "text", "ink", "highlighter", ...shapeTools] as const satisfies readonly AnnotationTool[];

const defaultTool = "ink";

function readPreferences(owner: string) {
  try {
    const entry = localStorage.getItem(`note-entry-tool:${owner}`);
    const last = localStorage.getItem(`note-last-tool:${owner}`);
    return {
      owner,
      entryToolMode: entryToolModes.find(mode => mode === entry) ?? defaultTool,
      lastTool: rememberedTools.find(tool => tool === last) ?? defaultTool,
    };
  } catch {
    return { owner, entryToolMode: defaultTool, lastTool: defaultTool } as const;
  }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); }
  catch { /* Keep the preference in the current reader when storage is unavailable. */ }
}

export function useEditingTool(owner: string) {
  const [tool, setTool] = useState<AnnotationTool>(defaultTool);
  const [saved, setSaved] = useState(() => readPreferences(owner));
  const preferences = saved.owner === owner ? saved : readPreferences(owner);
  if (saved !== preferences) setSaved(preferences);
  const { entryToolMode, lastTool } = preferences;

  const setEntryToolMode = (mode: EntryToolMode) => {
    setSaved(current => ({ ...current, entryToolMode: mode }));
    savePreference(`note-entry-tool:${owner}`, mode);
  };
  const startTool = (pencil: boolean) => {
    setTool(pencil ? "ink" : entryToolMode === "last" ? lastTool : entryToolMode);
  };
  const selectTool = (next: AnnotationTool) => {
    setTool(next);
    if (next === "eraser") return;
    setSaved(current => ({ ...current, lastTool: next }));
    savePreference(`note-last-tool:${owner}`, next);
  };
  return { tool, entryToolMode, setEntryToolMode, startTool, selectTool };
}
