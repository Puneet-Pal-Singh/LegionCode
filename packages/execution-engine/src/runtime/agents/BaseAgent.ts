// apps/brain/src/core/agents/BaseAgent.ts
// Phase 3D: Abstract base agent with shared planning and execution contracts

import type {
  AgentCapability,
  ExecutionContext,
  SynthesisContext,
  IAgent,
  RuntimeExecutionService,
  TaskResult,
} from "../types.js";
import { generateProposal } from "../planner/PlannerService.js";
import type { Task } from "../task/index.js";
import type { Plan, PlanContext } from "../planner/index.js";
import type { ILLMGateway } from "../llm/index.js";

export type {
  AgentCapability,
  PlanContext,
  ExecutionContext,
  SynthesisContext,
  IAgent,
};

export abstract class BaseAgent implements IAgent {
  abstract readonly type: string;

  constructor(
    protected readonly llmGateway: ILLMGateway,
    protected readonly executionService: RuntimeExecutionService,
  ) {}

  async plan(context: PlanContext): Promise<Plan> {
    return generateProposal(this.llmGateway, context);
  }

  abstract executeTask(
    task: Task,
    context: ExecutionContext,
  ): Promise<TaskResult>;
  abstract synthesize(context: SynthesisContext): Promise<string>;

  getCapabilities(): AgentCapability[] {
    return [];
  }

  getRuntimeExecutionService(): RuntimeExecutionService {
    return this.executionService;
  }
}
