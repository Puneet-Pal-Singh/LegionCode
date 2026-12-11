import { createHookDefinitionsClient as createClient } from "@legioncode/sdk";
import { getBrainHttpBase } from "../../lib/platform-endpoints.js";

export type { HookDefinition, HookDefinitionsClient } from "@legioncode/sdk";
export const createHookDefinitionsClient = () => createClient(getBrainHttpBase());
