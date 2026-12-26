import type {
  ToolboxCommandExecutionOptions,
  ToolboxCommandResult,
} from "../toolbox/contracts/ToolboxSession";

/** Operations available to the hosted runtime for one leased filesystem. */
export interface Sandbox {
  exec(
    argv: string[],
    options?: ToolboxCommandExecutionOptions,
  ): Promise<ToolboxCommandResult>;
  execIfRunning(
    argv: string[],
    options?: ToolboxCommandExecutionOptions,
  ): Promise<ToolboxCommandResult>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  destroy(): Promise<void>;
}
