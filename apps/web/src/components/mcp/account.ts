import { createContext } from "react";
import type { McpServer } from "./endpoint";
import type { Catalog } from "./client";

export type Account = {
  servers: McpServer[];
  checkedTools: Map<string, Array<{ name: string; description?: string }>>;
  loading: boolean;
  error: string;
  add(name: string, endpoint: string, bearer: string): Promise<void>;
  change(server: McpServer, action: "enable" | "disable" | "remove"): Promise<void>;
  authorize(server: McpServer, bearer: string): void;
  hasBearer(server: McpServer): boolean;
  connect(server: McpServer, signal: AbortSignal): Promise<Catalog>;
};

export const McpAccount = createContext<Account | null>(null);
