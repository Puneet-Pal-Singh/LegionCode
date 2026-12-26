import { SyntaxHighlighter, vscDarkPlus } from "../syntaxHighlighting.js";
import { CODE_TYPOGRAPHY_STYLE } from "./codeTypography.js";

interface DiffCodeTextProps {
  content: string;
  language: string;
  wrap?: boolean;
}

export function DiffCodeText({
  content,
  language,
  wrap = false,
}: DiffCodeTextProps) {
  const whiteSpace = wrap ? "pre-wrap" : "pre";
  if (language === "text" || content.length > 1000) {
    return (
      <span style={{ ...CODE_TYPOGRAPHY_STYLE, whiteSpace, overflowWrap: wrap ? "anywhere" : "normal" }}>
        {content}
      </span>
    );
  }
  return (
    <SyntaxHighlighter
      language={language}
      style={vscDarkPlus}
      PreTag="span"
      CodeTag="span"
      customStyle={{
        ...CODE_TYPOGRAPHY_STYLE,
        display: "inline",
        margin: 0,
        padding: 0,
        background: "transparent",
        overflow: "visible",
        whiteSpace,
      }}
      codeTagProps={{
        style: {
          ...CODE_TYPOGRAPHY_STYLE,
          display: "inline",
          whiteSpace,
          wordBreak: wrap ? "break-word" : "normal",
          background: "transparent",
        },
      }}
    >
      {content}
    </SyntaxHighlighter>
  );
}
