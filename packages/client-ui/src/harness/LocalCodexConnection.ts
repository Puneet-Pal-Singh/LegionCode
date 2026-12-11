import type { HarnessInstanceStatus } from "@repo/platform-protocol";

export type LocalCodexSignIn =
  | { state: "chatgpt" | "api_key" | "signed_out"; version: string }
  | { state: "not_found" | "unavailable" };

export type LocalCodexConnectionResult =
  | { state: "saved"; instance: HarnessInstanceStatus }
  | { state: "sign_in_required"; signIn: LocalCodexSignIn }
  | { state: "workspace_changed" | "unavailable" };

export interface LocalCodexConnection {
  connectionId: string;
  binary?: string;
  signIn?: () => Promise<void>;
  verify(): Promise<LocalCodexSignIn>;
  save?: () => Promise<LocalCodexConnectionResult>;
  chooseWorkspace?: () => void;
}
