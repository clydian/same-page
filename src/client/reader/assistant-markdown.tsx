import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";

export default function AssistantMarkdown({ text, heading }: { text: string; heading?: boolean }) {
  return (
    <div className="sa-prose" role={heading ? "heading" : undefined} aria-level={heading ? 2 : undefined}>
      <Markdown
        skipHtml
        disallowedElements={["img", "a", "input", "iframe", "script", "style", "object", "form"]}
        unwrapDisallowed
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { trust: false, maxExpand: 200, maxSize: 10, strict: "error" }]]}
      >
        {text}
      </Markdown>
    </div>
  );
}
