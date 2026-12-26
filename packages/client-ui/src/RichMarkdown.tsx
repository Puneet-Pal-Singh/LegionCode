import ReactMarkdown, { type Options } from "react-markdown";
import { MarkdownLink } from "./MarkdownLink.js";
import remarkGfm from "remark-gfm";

export default function RichMarkdown({ remarkPlugins, components, ...props }: Options) {
  return <ReactMarkdown {...props} components={{ a: MarkdownLink, ...components }} remarkPlugins={[remarkGfm, ...(remarkPlugins ?? [])]} />;
}
