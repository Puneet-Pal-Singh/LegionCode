import type {
  ToolboxCommandExecutionOptions,
  ToolboxCommandResult,
} from "../toolbox/contracts/ToolboxSession";

/** Operations available to the hosted runtime for one leased filesystem. */
export interface Sandbox {
  exec(command: string, options?: ToolboxCommandExecutionOptions): Promise<ToolboxCommandResult>;
  execIfRunning(command: string, options?: ToolboxCommandExecutionOptions): Promise<ToolboxCommandResult>;
  readFile(path: string, options: { encoding: "utf-8" }): Promise<{ success: boolean; content: string }>;
  writeFile(path: string, content: string): Promise<unknown>;
  destroy(): Promise<unknown>;
}
