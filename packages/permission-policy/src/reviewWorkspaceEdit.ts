// Review only structured, exact replacements. The workspace executor must still
// resolve paths under the authorized root and enforce its own write restrictions.
const sourceFile = /\.(?:[cm]?[jt]sx?|css|scss|html|vue|svelte|go|rs|py|java|kt|swift|c|cc|cpp|h|hpp|md|txt)$/i;
const sensitive = /(?:^|[/._-])(?:secrets?|credentials?|passwords?|tokens?|keys?|auth|security|permissions?|hooks?|scripts?|config|build|deploy|vendor|node_modules|agents|claude|skill|instructions|setup)(?:[/._-]|$)/i;

function routineEdit(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const edit = value as Record<string, unknown>;
  const { path, oldText, newText } = edit;
  if (typeof path !== "string" || !sourceFile.test(path) || sensitive.test(path) ||
      !path.split("/").every(part => /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/.test(part))) return false;
  if (edit.replaceAll !== undefined && edit.replaceAll !== false) return false;
  if (edit.expectedReplacements !== undefined && edit.expectedReplacements !== 1) return false;
  if (typeof oldText !== "string" || typeof newText !== "string" || !oldText.trim() || !newText.trim()) return false;
  if (oldText.length + newText.length > 4096 || newText.trim().length * 2 < oldText.trim().length) return false;
  return !/\0|-----BEGIN .*PRIVATE KEY-----|(?:api[_-]?key|password|access[_-]?token|secret)\s*[:=]/i.test(oldText + "\n" + newText);
}

export function isRoutineWorkspaceEdit(tool: string, input: Record<string, unknown>): boolean {
  if (tool === "edit_file") return routineEdit(input);
  if (tool !== "multi_edit" || !Array.isArray(input.edits)) return false;
  return input.edits.length > 0 && input.edits.length <= 4 && input.edits.every(routineEdit);
}
