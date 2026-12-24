// Never interpret prose as a tool call. Hold potential protocol openers across
// token boundaries; only the SDK's tool events can reach component validation.
const names = ["show_components", "read_musicxml", "read_sources", "read_page"];
const opener = /(`{1,2})([^`\r\n]+)\1(?!`)|[`~{<]|\[(?=[{\s]|$)|show_components|read_musicxml|read_sources|read_page/gi;
const field =
  /[{,]\s*["']?(?:surface|components?|dataModel|widgets|tool_calls?|tool_name|arguments|createSurface|updateComponents)\b/i;
const invocation =
  /<\|?(?:tool_call|function|tools?)\b|(?:show_components|read_musicxml|read_sources|read_page)(?:\s*[(<{:]|$)|["']name["']\s*:\s*["'](?:show_components|read_musicxml|read_sources|read_page)/i;

function pendingStart(text: string) {
  for (const match of text.matchAll(opener)) {
    // Release closed inline Markdown, but keep fences and tool syntax buffered.
    const inline = match[2];
    if (inline && !field.test(inline) && !invocation.test(inline)) continue;
    return match.index;
  }
  return -1;
}

export function proseStream(emit: (text: string) => void, code: boolean) {
  let held = "";
  return {
    push(delta: string) {
      if (code) return emit(delta);
      held += delta;
      const start = pendingStart(held);
      if (start === 0) return;
      let end = start;
      if (start < 0) {
        const tail = held.match(/[a-z_]{1,16}$/i)?.[0];
        end = held.length;
        if (tail && names.some((name) => name.startsWith(tail.toLowerCase()))) end -= tail.length;
      }
      if (end) emit(held.slice(0, end));
      held = held.slice(end);
    },
    flush() {
      const hidden = field.test(held) || invocation.test(held);
      if (hidden) {
        // Keep earlier inline Markdown but drop the entire suspect suffix,
        // including the opening fence and any partial nested tool arguments.
        held = held.split(/```|~~~|[{<]|\[\s*{|show_components|read_musicxml|read_sources|read_page/i, 1)[0];
      }
      if (held) emit(held);
      held = "";
      return hidden;
    },
  };
}
