// apps/brain/src/core/agents/ReviewAgent.ts
// Phase 3D: Concrete agent for code review tasks

import type {
  AgentCapability,
  AgentType,
  ExecutionContext,
  SynthesisContext,
  TaskResult,
} from "../types.js";
import { projectVisibleTranscriptText } from "@repo/platform-protocol";
import type { Task } from "../task/index.js";
import { BaseAgent } from "./BaseAgent.js";
import { UnsupportedTaskTypeError } from "./CodingAgent.js";
import { validateSafePath, extractStructuredField } from "./validation.js";
import {
  extractExecutionFailure,
  formatExecutionResult,
  formatTaskOutput,
} from "./ResultFormatter.js";

export class ReviewAgent extends BaseAgent {
  readonly type: AgentType = "review";

  async executeTask(
    task: Task,
    context: ExecutionContext,
  ): Promise<TaskResult> {
    console.log(
      `[agents/review] Executing task ${task.id} (${task.type}) in run ${context.runId}`,
    );

    switch (task.type) {
      case "analyze":
        return this.executeAnalyze(task, context);
      case "review":
        return this.executeReview(task, context);
      default:
        throw new UnsupportedTaskTypeError(String(task.type));
    }
  }

  async synthesize(context: SynthesisContext): Promise<string> {
    console.log(`[agents/review] Synthesizing review for run ${context.runId}`);

    const taskSummaries = context.completedTasks
      .map(
        (t) =>
          `- Task ${t.id}: ${t.status} — ${formatTaskOutput(t.output?.content)}`,
      )
      .join("\n");

    const result = await this.llmGateway.generateText({
      context: {
        runId: context.runId,
        sessionId: context.sessionId,
        agentType: this.type,
        phase: "synthesis",
      },
      messages: [
        {
          role: "system",
          content:
            "Summarize the code review findings into a structured report with issues, suggestions, and overall assessment.",
        },
        {
          role: "user",
          content: `Original request: ${context.originalPrompt}\n\nReview findings:\n${taskSummaries}`,
        },
      ],
      model: context.modelId,
      providerId: context.providerId,
      runtimeModelId: context.runtimeModelId,
      providerTransport: context.providerTransport,
      providerEndpoint: context.providerEndpoint,
    });
    return projectVisibleTranscriptText(result.parts ?? []);
  }

  getCapabilities(): AgentCapability[] {
    return [
      { name: "file_read", description: "Read files for review" },
      { name: "code_review", description: "Analyze and review code quality" },
      { name: "suggest_fixes", description: "Suggest code improvements" },
    ];
  }

  private async executeAnalyze(
    task: Task,
    context: ExecutionContext,
  ): Promise<TaskResult> {
    const path =
      extractStructuredField(task.input, "path") ?? task.input.description;
    validateSafePath(path);

    const result = await this.executionService.execute(
      "filesystem",
      "read_file",
      {
        path,
      },
    );
    const failure = extractExecutionFailure(result);
    if (failure) {
      return {
        taskId: task.id,
        status: "FAILED",
        error: { message: failure },
        completedAt: new Date(),
      };
    }

    const analysisResult = await this.llmGateway.generateText({
      context: {
        runId: context.runId,
        sessionId: context.sessionId,
        taskId: task.id,
        agentType: this.type,
        phase: "task",
      },
      messages: [
        {
          role: "system",
          content:
            "Analyze the following code for quality, patterns, and potential issues.",
        },
        { role: "user", content: formatExecutionResult(result) },
      ],
      model: context.modelId,
      providerId: context.providerId,
      runtimeModelId: context.runtimeModelId,
      providerTransport: context.providerTransport,
      providerEndpoint: context.providerEndpoint,
    });

    return this.buildSuccessResult(task.id, projectVisibleTranscriptText(analysisResult.parts ?? []));
  }

  private async executeReview(
    task: Task,
    context: ExecutionContext,
  ): Promise<TaskResult> {
    const reviewResult = await this.llmGateway.generateText({
      context: {
        runId: context.runId,
        sessionId: context.sessionId,
        taskId: task.id,
        agentType: this.type,
        phase: "task",
      },
      messages: [
        {
          role: "system",
          content:
            "Provide a detailed code review with issues, suggestions, and severity ratings.",
        },
        { role: "user", content: task.input.description },
      ],
      model: context.modelId,
      providerId: context.providerId,
      runtimeModelId: context.runtimeModelId,
      providerTransport: context.providerTransport,
      providerEndpoint: context.providerEndpoint,
    });

    return this.buildSuccessResult(task.id, projectVisibleTranscriptText(reviewResult.parts ?? []));
  }

  private buildSuccessResult(taskId: string, content: string): TaskResult {
    return {
      taskId,
      status: "DONE",
      output: { content },
      completedAt: new Date(),
    };
  }
}
