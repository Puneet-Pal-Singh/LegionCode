import { parseDocument } from "yaml";

export function yaml(text: string) {
  if (text.length > 8192) throw new Error("Skill metadata too large");
  const doc = parseDocument(text, { logLevel: "silent", prettyErrors: false });
  if (doc.errors.length || doc.warnings.length) throw new Error("Invalid skill metadata");
  return doc.toJS({ maxAliasCount: 0 }) as unknown;
}
