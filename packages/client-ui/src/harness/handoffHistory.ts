import { createContext } from "react";
import { readCanonicalTurnId, type HandoffMessage } from "@legioncode/sdk";
import type { ChatInterfaceEntry } from "../conversation/chat-interface/chatEntries.js";
import { buildLifecycleTerminalViewModel } from "../conversation/chat-interface/LifecycleTerminalViewModel.js";

export const HandoffHistory = createContext<() => readonly HandoffMessage[]>(() => []);

/** Read only the current loaded branch at the moment of the user's action.
 * Never serialize the projection, file contents, attachments or workflow items. */
export function readHandoffHistory(entries: readonly ChatInterfaceEntry[]): HandoffMessage[] {
  const messages: HandoffMessage[] = [];
  for (const entry of entries) {
    if (entry.historyStatus === "revised") continue;
    if (entry.kind === "message") {
      const { message, projection } = entry;
      if (!message.content.trim()) continue;
      if (message.role === "user") {
        if (!projection && !readCanonicalTurnId(message) && message.id.startsWith("client_msg_")) continue;
        messages.push({ id: "user/" + message.id, role: "user", text: message.content });
      } else if (message.role === "assistant" && !projection?.lastSequence) {
        // Legacy messages can contain intermediate phases. Only plain answers
        // and explicitly final content are portable.
        const data = message.data;
        const metadata = data && typeof data === "object" && "metadata" in data ? data.metadata : null;
        if (metadata && typeof metadata === "object" && "phase" in metadata && metadata.phase !== "final_answer") continue;
        messages.push({ id: "assistant/" + message.id, role: "assistant", text: message.content });
      }
      continue;
    }
    const { terminal, turnId, assistantText, turnDiff } = entry.projection;
    if (!terminal || turnId !== entry.turnId) continue;
    const text = terminal.state === "completed" ? buildLifecycleTerminalViewModel(entry.projection)?.content ?? "" :
      terminal.state === "interrupted" ? assistantText : "";
    if (text.trim()) messages.push({ id: "answer/" + turnId, role: "assistant", text });
    const files = turnDiff?.turnId === turnId ? turnDiff.files.filter(file => file.status !== "unchanged") : [];
    if (files.length || terminal.state === "interrupted") {
      const names = files.slice(0, 16).map(file => file.status + " " + file.path);
      if (files.length > names.length) names.push("… " + (files.length - names.length) + " more");
      messages.push({ id: "work/" + turnId, role: "activity", text: [terminal.state, ...names].join("\n") });
    }
  }
  return messages;
}
