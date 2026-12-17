import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

export default function RichMarkdown({ remarkPlugins, ...props }: Options) {
  return <ReactMarkdown {...props} remarkPlugins={[remarkGfm, ...(remarkPlugins ?? [])]} />;
}
