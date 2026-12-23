import { useMemo } from "react";

const previewPolicy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

// Parse in an inert template. Even a sandboxed link can otherwise navigate
// its own frame, revealing the reader's address to an external site.
function staticDocument(source: string) {
  if (typeof document === "undefined" || source.length > 512_000) return null;
  const template = document.createElement("template");
  template.innerHTML = source;
  for (const item of template.content.querySelectorAll(
    "script,base,link,meta,iframe,object,embed,form,template,svg,math,audio,video",
  )) item.remove();
  for (const item of template.content.querySelectorAll("*")) {
    for (const attribute of [...item.attributes]) {
      if (/^(?:on|href$|srcset$|target$|ping$|action$|formaction$)/i.test(attribute.name)) {
        item.removeAttribute(attribute.name);
      }
    }
  }
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${previewPolicy}">${template.innerHTML}`;
}

export function HtmlPreview({ content, title }: { content: string; title: string }) {
  const html = useMemo(() => staticDocument(content), [content]);
  if (html === null) return <p role="status">Preview unavailable. Open the source to review this document.</p>;
  return (
    <iframe title={title} className="h-full min-h-64 w-full rounded-lg border-0 bg-white"
      sandbox="" referrerPolicy="no-referrer" loading="lazy" srcDoc={html} />
  );
}
