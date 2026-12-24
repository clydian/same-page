// Never interpret prose as a tool call. Hold potential protocol openers across
// token boundaries; only the SDK's tool events can reach component validation.
const names = ["show_components", "read_musicxml", "read_sources", "read_page"];
const opener = /[`~{<]|\[(?=[{\s]|$)|show_components|read_musicxml|read_sources|read_page/i;
const field =
  /[{,]\s*["']?(?:surface|components?|dataModel|widgets|tool_calls?|tool_name|arguments|createSurface|updateComponents)\b/i;
const invocation =
  /<\|?(?:tool_call|function|tools?)\b|(?:show_components|read_musicxml|read_sources|read_page)(?:\s*[(<{:]|$)|["']name["']\s*:\s*["'](?:show_components|read_musicxml|read_sources|read_page)/i;

export function proseStream(emit: (text: string) => void, code: boolean) {
  let held = "";
  return {
    push(delta: string) {
      if (code) return emit(delta);
      held += delta;
      const start = held.search(opener);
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
