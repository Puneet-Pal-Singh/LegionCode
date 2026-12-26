export type CloudRequest = { cloudRole?: "explore"; count: 1 | 2; direct: boolean; assignments: string[] };

const buildAndFeature = /^(?:heavy )?builds? (?:and|&) (?:the )?(?:parallel )?(?:work )?features?(?: work)?$/iu;
const transfer = /^(?:please )?(?:move|send|delegate|run|start|offload) (?:the )?(.{1,240}?) (?:in|on|to) (?:the )?(?:legioncode )?cloud(?: (?:agents?|workers?))?[.!]?$/iu;
const assignment = /^(?:(?:heavy|project|production|release|frontend|backend|parallel) )?(?:builds?|features?|feature work|tests?|lint|type checks?|checks?|code review)$/iu;

// Match only the human's standalone Send. Quoted examples, conditional
// instructions and ambiguous requests stay in the ordinary conversation.
export function cloudRequest(input: string): CloudRequest | undefined {
  const text = input.trim();
  const command = /^\/cloud(?:\s+(exec|review|explore)\b)?(?:\s+([\s\S]+))?$/iu.exec(text);
  if (command) {
    const task = command[2]?.trim() ?? "";
    const direct = !!task && command[1]?.toLowerCase() !== "review" &&
      !/^(?:-|\?|how\b|what\b|why\b|don't\b|do not\b|never\b|cancel\b|stop\b)/iu.test(task) &&
      !/[?？]|-----BEGIN .*PRIVATE KEY|(?:password|api[_-]?key|token|secret|authorization)\s*[:=]/iu.test(task);
    return { direct, count: 1, assignments: [task], cloudRole: command[1]?.toLowerCase() === "explore" ? "explore" : undefined };
  }
  if (text.length > 500 || /[?？"“”`\r\n]/u.test(text)) return;
  if (/^(?:please )?(?:use|launch|start|run|spin up) (?:two|2) cloud (?:agents|workers)[.!]?$/iu.test(text))
    return { direct: false, count: 2, assignments: ["", ""] };
  const scope = transfer.exec(text)?.[1];
  if (!scope) return;
  if (buildAndFeature.test(scope)) {
    return { direct: true, count: 2, assignments: [
      "Run the project build in Cloud. Report the command, outcome and any blockers. Do not edit source files.",
      "Handle only the requested feature work. Check the project instructions for scope. If the feature is unspecified, ask for the requirements before editing. Leave the build to the other worker.",
    ] };
  }
  if (assignment.test(scope)) return { direct: true, count: 1, assignments: [text] };
}
