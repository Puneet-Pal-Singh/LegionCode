export type CloudRequest = { continuation?: boolean; environmentName?: string; cloudRole?: "explore"; count: 1 | 2; direct: boolean; assignments: string[] };

const buildAndFeature = /^(?:heavy )?builds? (?:and|&) (?:the )?(?:parallel )?(?:work )?features?(?: work)?$/iu;
const transfer = /^(?:please )?(?:move|send|delegate|take|run|start|offload) (?:the |my )?(.{1,240}?) (?:in|on|to) (?:the )?(?:legioncode )?cloud(?: (?:agents?|workers?))?[.!]?$/iu;
const assignment = /^(?:(?:heavy|heavier|big|bigger|large|full|project|production|release|frontend|backend|parallel|ci) )?(?:builds?|features?|feature work|tests?|test suite|lint|type ?checks?|ci checks?|checks?|code review)$/iu;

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
  const named = /^(?:please )?(?:use|start in) (?:the )?([\w .-]{1,80}?) cloud environment (?:to |for )(.+)$/iu.exec(text);
  const explicit = /^(?:please )?(?:run|do|start|offload|delegate|move|send) (?:this |the )?(?:task |work |checks? )?(?:in|to|on) (?:the )?cloud:\s*(.+)$/iu.exec(text);
  if (named || explicit) {
    const task = (named?.[2] ?? explicit?.[1])!.trim();
    if (!task || /^(?:if|unless|never|don't|do not|stop|cancel)\b/iu.test(task)) return;
    return { direct: true, count: 1, assignments: [task], environmentName: named?.[1]?.trim() };
  }
  const scope = transfer.exec(text)?.[1];
  if (!scope) return;
  if (/^(?:it|this|this (?:task|chat|conversation|work)|(?:(?:bigger|larger|big|heavy|heavier|remaining),? ){0,2}(?:tasks?|work|workload))$/iu.test(scope)) {
    return { direct: true, count: 1, continuation: true, assignments: [
      "Continue the user's task in this checkout. Verify the current state first. Respect all restrictions and ask if scope is unclear.",
    ] };
  }
  if (buildAndFeature.test(scope)) {
    return { direct: true, count: 2, assignments: [
      "Run the project build in Cloud. Report the command, outcome and any blockers. Do not edit source files.",
      "Handle only the requested feature work. Check the project instructions for scope. If the feature is unspecified, ask for the requirements before editing. Leave the build to the other worker.",
    ] };
  }
  if (assignment.test(scope)) return { direct: true, count: 1, assignments: [text] };
}
