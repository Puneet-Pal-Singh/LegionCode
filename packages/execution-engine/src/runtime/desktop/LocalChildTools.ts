/** The same allowlist gates provider discovery, policy and backend dispatch. */
export const LOCAL_CHILD_TOOLS = ["list_files", "glob", "read_file"] as const;

export function isLocalChildTool(name: string): name is typeof LOCAL_CHILD_TOOLS[number] {
  return LOCAL_CHILD_TOOLS.some(id => id === name);
}
