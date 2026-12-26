import type { ExtraProps } from "react-markdown";
import type { ReplyDocument } from "./DocumentCards.js";

type Element = NonNullable<ExtraProps["node"]>;
type Child = Element["children"][number];
const groups = new WeakMap<Element, ReplyDocument[]>();

export function replyDocuments(node: Element | undefined) {
  return node && groups.get(node);
}

function linkedDocument(href: string): ReplyDocument | undefined {
  if (!/^https:\/\//iu.test(href)) return;
  try {
    const url = new URL(href);
    if (url.username || url.password) return;
    const name = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    if (!/\.(pdf|docx?|md|html?)$/iu.test(name) || /[\\/\p{Cc}\p{Cf}]/u.test(name)) return;
    return { name, href: url.href };
  } catch { return; }
}

function fencedDocument(node: Element): ReplyDocument | undefined {
  const code = node.children[0];
  if (code?.type !== "element" || code.tagName !== "code") return;
  const kind = String(code.properties.className ?? "").replace(/^language-/, "");
  const text = code.children[0];
  if (!["artifact-md", "artifact-html", "html-preview"].includes(kind) || text?.type !== "text") return;
  const ext = kind === "artifact-md" ? "md" : "html";
  const meta = (code.data as { meta?: string } | undefined)?.meta?.trim();
  const name = meta && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,120}$/u.test(meta) && meta.endsWith("." + ext)
    ? meta : "Report-" + (node.position?.start.line ?? 1) + "." + ext;
  const title = ext === "html" ? /<title>([^<>]{1,180})<\/title>/iu.exec(text.value)?.[1]?.trim() : undefined;
  return { name, source: text.value, title };
}

// Run after Markdown parsing so quoted fences and code examples stay intact.
// Keep links in the prose, and never pass source into DOM attributes.
export function collectReplyDocuments() {
  return (tree: unknown) => {
    const root = tree as { children: Child[] };
    const documents: ReplyDocument[] = [];
    const seen = new Set<string>();
    function collect(node: Child) {
      if (node.type !== "element" || ["blockquote", "code", "pre"].includes(node.tagName)) return;
      if (node.tagName === "a" && typeof node.properties.href === "string") {
        const doc = linkedDocument(node.properties.href);
        if (doc?.href && !seen.has(doc.href)) {
          seen.add(doc.href);
          documents.push(doc);
        }
      }
      node.children.forEach(collect);
    }
    root.children = root.children.filter(child => {
      if (child.type === "element" && child.tagName === "pre") {
        const doc = fencedDocument(child);
        if (doc) {
          documents.push(doc);
          return false;
        }
      }
      collect(child);
      return true;
    });
    if (!documents.length) return;
    const group: Element = { type: "element", tagName: "section", children: [], properties: {} };
    groups.set(group, documents);
    root.children.push(group);
  };
}
