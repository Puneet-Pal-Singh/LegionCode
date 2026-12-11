import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import type { McpCall } from "@legioncode/execution-engine/runtime/tools/McpCallTool";
import { webPage, type WebMcpPage } from "../../shared/web-mcp";
import { pageTools } from "./web-forms";

const world = 1005;

// Bound to a single guest document. Navigation, renderer loss and tab closure
// revoke the capability, including same-origin reloads and in-page navigation.
export class WebMcpDocument {
  private current?: WebMcpPage;
  private generation = 0;
  private busy = false;
  private documentStart = 0;
  constructor(private readonly contents: WebContents) {}

  clear() {
    this.generation++;
    this.current = undefined;
  }

  get snapshot() {
    if (this.contents.isDestroyed() || this.contents.isLoadingMainFrame()) return;
    return this.current;
  }

  private async run(origin: string, call: Parameters<typeof pageTools>[1], signal: AbortSignal) {
    signal.throwIfAborted();
    const generation = this.generation;
    const encoded = JSON.stringify(JSON.stringify(call));
    const code = "(" + pageTools.toString() + ")(" + JSON.stringify(origin) + ",JSON.parse(" + encoded + "))";
    const result: unknown = await Promise.race([
      this.contents.executeJavaScriptInIsolatedWorld(world, [{ code }]),
      new Promise<null>(resolve => signal.addEventListener("abort", () => resolve(null), { once: true })),
    ]);
    signal.throwIfAborted();
    if (generation !== this.generation || this.contents.isDestroyed()) return null;
    return result;
  }

  async discover() {
    if (this.busy) return this.snapshot;
    const { origin, hostname } = new URL(this.contents.getURL());
    if (origin.length > 300) return;
    const signal = AbortSignal.timeout(3000);
    const discovery = await this.run(origin, null, signal);
    if (!Array.isArray(discovery)) return;
    const [start, tools] = discovery;
    if (typeof start !== "number" || !Array.isArray(tools) || !tools.length) { this.clear(); return; }
    if (start !== this.documentStart) this.clear();
    this.documentStart = start;
    const prior = this.current;
    if (prior?.origin === origin && JSON.stringify(prior.tools) === JSON.stringify(tools)) return prior;
    const revision = randomUUID();
    const name = "web-" + hostname.replace(/[^\w.-]/g, "-").slice(0, 56) + "-" + revision.slice(0, 8);
    this.current = webPage.parse({ name, revision, origin, tools });
    return this.current;
  }

  async invoke(input: McpCall, revision: string, signal: AbortSignal) {
    const page = this.snapshot;
    const tool = page?.tools.find(t => t.name === input.tool);
    if (this.busy || !page || page.name !== input.server || page.revision !== revision || !tool) return null;
    this.busy = true;
    try {
      const result = await this.run(page.origin, {
        ...tool, start: this.documentStart, input: input.arguments,
      }, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
      return this.snapshot === page && typeof result === "string" ? result : null;
    } finally {
      this.busy = false;
    }
  }
}
