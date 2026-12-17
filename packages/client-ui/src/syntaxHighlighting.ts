/// <reference types="react-syntax-highlighter" />

// Consumers restrict ambient types. Include the package's subpath declarations
// here so the renderer can import the async grammar loader directly.
export { default as SyntaxHighlighter } from "react-syntax-highlighter/dist/esm/prism-async";
export { default as vscDarkPlus } from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";
