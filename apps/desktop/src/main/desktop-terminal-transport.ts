import { MessageChannelMain, type IpcMainInvokeEvent, type MessagePortMain } from "electron";
import {
  LOCAL_TERMINAL_LIMIT, TERMINAL_EVENT_CHANNEL, TerminalCommandSchema, TerminalEventSchema, type TerminalOpen,
} from "../shared/desktop-terminal";

type ConnectTerminal = (request: TerminalOpen, port: MessagePortMain) => void;

export class DesktopTerminalTransport {
  private readonly sessions = new Map<number, Map<string, MessagePortMain>>();

  constructor(private readonly connect: ConnectTerminal) {}

  dispatch(event: IpcMainInvokeEvent, input: unknown): void {
    const command = TerminalCommandSchema.parse(input);
    const sender = event.sender;
    const senderId = sender.id;
    const existing = this.sessions.get(senderId);
    if (command.operation !== "open") {
      const port = existing?.get(command.id);
      if (command.operation === "close") port?.close();
      else port?.postMessage(command);
      return;
    }
    const frame = event.senderFrame;
    if (!frame || existing?.has(command.id) || (existing?.size ?? 0) >= LOCAL_TERMINAL_LIMIT)
      throw new Error("Unable to open another terminal");
    const owned = existing ?? new Map<string, MessagePortMain>();
    this.sessions.set(senderId, owned);
    const { port1, port2 } = new MessageChannelMain();
    owned.set(command.id, port1);

    const emit = (value: unknown) => {
      if (sender.isDestroyed() || frame.detached) return;
      try {
        frame.send(TERMINAL_EVENT_CHANNEL, value);
      } catch {
        port1.close();
      }
    };
    let ended = false;
    port1.on("message", ({ data }) => {
      const parsed = TerminalEventSchema.safeParse(data);
      if (frame.detached || !parsed.success || parsed.data.id !== command.id) {
        port1.close();
        return;
      }
      const { type } = parsed.data;
      ended = type === "agent_access_changed" || type === "agent_missing" || type === "exit" || type === "error" || type === "closed";
      emit(parsed.data);
    });
    port1.once("close", () => {
      if (owned.get(command.id) === port1) owned.delete(command.id);
      if (owned.size === 0 && this.sessions.get(senderId) === owned) this.sessions.delete(senderId);
      if (!ended) emit({ id: command.id, type: "closed" });
    });
    try {
      port1.start();
      this.connect(command, port2);
    } catch (error) {
      ended = true;
      port1.close();
      port2.close();
      throw error;
    }
  }

  closeForSender(sender: number): void {
    const owned = this.sessions.get(sender);
    this.sessions.delete(sender);
    for (const port of owned?.values() ?? []) port.close();
  }
}
