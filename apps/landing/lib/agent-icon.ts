export function agentIconSrc(name: string) {
  const id = name.toLowerCase().replaceAll(" ", "");
  if (id === "legioncode") return "/assets/legioncode-icon.svg";
  if (id === "claudecode") return "/brands/claude.svg";
  return `/brands/${id}.svg`;
}
