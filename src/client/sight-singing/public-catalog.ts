import { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { readBody } from '../../shared/read-transport';
import { diagnosticFetch } from '../diagnostics/diagnostics';
import { buildMelody, loadMelodyScore } from './melody';
import { exerciseXml, publicExercises } from './public-exercises';
import { readSightSinging } from './read';
import { groupSingingParts } from './singing-part';

const path = '/api/guest/sight-singing/questions';
const catalogSchema = z.object({
  choirId: z.string().optional(),
  questions: z.array(z.object({ id: z.uuid(), title: z.string(), version: z.number().int().positive(), editToken: z.uuid().optional() })),
});
type Catalog = z.infer<typeof catalogSchema>;
export type PublicQuestion = Catalog['questions'][number];

export function preparePublicScore(bytes: Uint8Array) {
  const document = loadMelodyScore(bytes);
  const last = document.visits.length - 1;
  const parts = groupSingingParts(document.singingVoices.flatMap(voice => {
    const melody = buildMelody(document, voice, 0, last);
    return typeof melody === 'string' ? [] : [{ voice, melody }];
  }), voice => voice.name);
  return { document, parts, last };
}

export function usePublicCatalog(userId: string | null) {
  const [result, setCatalog] = useState<{ userId: string | null; catalog: Catalog }>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('online', refresh);
    void readSightSinging(path, catalogSchema, signal).then(data => {
      if (!signal.aborted) { setCatalog({ userId, catalog: data }); setFailed(false); }
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => { controller.abort(); window.removeEventListener('online', refresh); };
  }, [revision, userId]);
  return { catalog: result?.userId === userId ? result.catalog : undefined, failed, refresh: () => setRevision(value => value + 1) };
}

export function usePublicScore(id: string, version: number) {
  const [attempt, retry] = useState(0);
  const key = JSON.stringify([id, version, attempt]);
  const [loaded, setLoaded] = useState<{ key: string; score?: ReturnType<typeof preparePublicScore> }>();
  useEffect(() => {
    if (!version) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    void (async () => {
      const response = await diagnosticFetch(`${path}/${id}/score?version=${version}`, { signal });
      if (!response.ok) throw new Error('public_score_unavailable');
      const bytes = await readBody(response, signal);
      signal.throwIfAborted();
      setLoaded({ key, score: preparePublicScore(bytes) });
    })().catch(() => { if (!controller.signal.aborted) setLoaded({ key }); });
    return () => controller.abort();
  }, [id, version, key]);
  const drill = publicExercises.find(item => item.id === id);
  const basic = useMemo(() => drill && preparePublicScore(exerciseXml(drill.bars)), [drill]);
  return { score: drill ? basic : loaded?.key === key ? loaded.score : undefined,
    loading: !!version && loaded?.key !== key, retry: () => retry(value => value + 1) };
}
