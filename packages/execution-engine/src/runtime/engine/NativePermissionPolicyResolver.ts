import type { ProductMode } from "@repo/shared-types";
import type { PermissionPolicy, RuleSetPolicy } from "@repo/permission-policy";

export class NativePermissionPolicyResolver {
  constructor(private readonly productMode: ProductMode) {}

  async resolve(): Promise<PermissionPolicy> {
    const allowLow = ruleSet("allow", "low");
    const askHigh = ruleSet("ask", "high");
    const fullAccess = this.productMode === "full_agent";
    const tools =
      this.productMode === "ask_always"
        ? ruleSet(
            "allow",
            "low",
            [
              "write_file",
              "edit_file",
              "multi_edit",
              "apply_patch",
              "format_file",
            ].map((toolName) => ({
              id: `supervised-${toolName}`,
              pattern: toolName,
              effect: "ask" as const,
              riskLevel: "high" as const,
              reason:
                "Supervised mode requires confirmation for workspace changes.",
              approvalPrompt: "Allow this workspace file change?",
            })),
          )
        : allowLow;

    // Structured executables use the tool domain, independently of shell commands.
    const executableTools: RuleSetPolicy = {
      ...tools,
      rules: [
        ...tools.rules,
        {
          id: "desktop-mcp-approval",
          pattern: "mcp_call",
          effect: "ask",
          riskLevel: "high",
          reason: "Configured servers may access local files or external services.",
          approvalPrompt: "Allow this MCP call with your user permissions? It may send data externally or modify files.",
        },
        {
          id: "native-single-executable-approval",
          pattern: "run_executable",
          effect: fullAccess ? "allow" : "ask",
          riskLevel: "high",
          reason: fullAccess ? "Full access permits host commands." :
            "Running this exact executable and argv requires approval for invoking-user host file, network and IPC access; subprocesses and signals to other PIDs are denied.",
          approvalPrompt:
            "Run this executable with these exact arguments using your macOS user file/network/IPC access, including outside this workspace? Subprocesses and signals to other PIDs are denied.",
        },
      ],
    };
    return {
      commands: fullAccess ? ruleSet("allow", "high") : askHigh,
      paths: allowLow,
      network: askHigh,
      git: ruleSet("ask", "high", ["git_status", "git_diff"].map((operation) => ({
        id: `inspect-${operation}`,
        pattern: operation,
        effect: "allow" as const,
        riskLevel: "low" as const,
        reason: "Inspect changes in the selected repository.",
      }))),
      packageManagers: askHigh,
      secrets: ruleSet("deny", "critical"),
      externalServices: askHigh,
      tools: executableTools,
    };
  }
}

function ruleSet(
  defaultEffect: RuleSetPolicy["defaultEffect"],
  defaultRiskLevel: RuleSetPolicy["defaultRiskLevel"],
  rules: RuleSetPolicy["rules"] = [],
): RuleSetPolicy {
  return { defaultEffect, defaultRiskLevel, rules };
}
