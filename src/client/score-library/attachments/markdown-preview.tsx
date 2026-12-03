import Markdown from "react-markdown";
import { useMessages } from "../../../i18n";
import { safeAttachmentUrl } from "../../../shared/attachments";

export default function MarkdownPreview({ text }: { text: string }) {
  const t = useMessages("library");
  return <div className="attachment-prose">
    <Markdown skipHtml urlTransform={url => safeAttachmentUrl(url) || undefined} components={{
      img: () => null,
      a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>,
    }}>{text}</Markdown>
    {!text && <p className="attachment-help">{t("markdownAttachmentNoTextYet")}</p>}
  </div>;
}
