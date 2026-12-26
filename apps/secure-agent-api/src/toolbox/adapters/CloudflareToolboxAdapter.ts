import type { Sandbox } from "../../ports/Sandbox";
import type {
  ToolboxCommandExecutionOptions,
  ToolboxCommandExecutor,
  ToolboxCommandResult,
} from "../contracts/ToolboxSession";

export class CloudflareToolboxAdapter implements ToolboxCommandExecutor {
  constructor(private sandbox: Sandbox) {}

  async execute(
    argv: string[],
    options?: ToolboxCommandExecutionOptions,
  ): Promise<ToolboxCommandResult> {
    // A lost reply does not prove the command never ran. Dispatch once.
    return options?.borrowedLease
      ? this.sandbox.execIfRunning(argv, options)
      : this.sandbox.exec(argv, options);
  }
}
