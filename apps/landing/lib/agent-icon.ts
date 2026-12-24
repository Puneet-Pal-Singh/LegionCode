export function agentIconSrc(name: string) {
  const id = name.toLowerCase().replaceAll(" ", "");
  return id === "legioncode"
    ? "/assets/legioncode-icon.svg"
    : `/brands/${id}.svg`;
}
