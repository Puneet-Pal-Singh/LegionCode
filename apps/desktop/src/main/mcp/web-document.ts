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
  private lifetime = new AbortController();
  private running?: Promise<unknown>;
  private scanning?: Promise<WebMcpPage | undefined>;
  private documentStart = 0;
  constructor(private readonly contents: WebContents) {}

  clear() {
    this.current = undefined;
    this.scanning = undefined;
    this.lifetime.abort();
    this.lifetime = new AbortController();
  }

  get snapshot() {
    if (this.contents.isDestroyed() || this.contents.isLoadingMainFrame()) return;
    return this.current;
  }

  private async run(origin: string, call: Parameters<typeof pageTools>[1], parent: AbortSignal) {
    const signal = AbortSignal.any([parent, this.lifetime.signal]);
    signal.throwIfAborted();
    // The guest has a separate JS realm. Give each invocation its own
    // controller there so Stop and same-document navigation reach the tool.
    const key = JSON.stringify("legioncode-webmcp-" + randomUUID());
    const encoded = JSON.stringify(JSON.stringify(call));
    const code = `(async () => {
      const controller = new AbortController();
      globalThis[${key}] = controller;
      try {
        return await (${pageTools.toString()})(${JSON.stringify(origin)}, JSON.parse(${encoded}), controller.signal);
      } finally {
        delete globalThis[${key}];
      }
    })()`;
    let resolve!: (value: null) => void;
    const cancelled = new Promise<null>(done => { resolve = done; });
    const abort = () => {
      resolve(null);
      if (this.contents.isDestroyed()) return;
      void this.contents.executeJavaScriptInIsolatedWorld(world, [
        { code: `globalThis[${key}]?.abort(); delete globalThis[${key}];` },
      ]).catch(() => undefined);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const execution = this.contents.executeJavaScriptInIsolatedWorld(world, [{ code }]);
      if (call) {
        // Stop may finish before a website acknowledges cancellation. Do
        // not overlap it with another invocation on the same document.
        this.running = execution;
        const release = () => { if (this.running === execution) this.running = undefined; };
        void execution.then(release, release);
      }
      const result: unknown = await Promise.race([execution, cancelled]);
      signal.throwIfAborted();
      return this.contents.isDestroyed() ? null : result;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  async discover() {
    if (this.running) return this.snapshot;
    if (this.scanning) return this.scanning;
    const lifetime = this.lifetime;
    const scan = this.readCatalog();
    this.scanning = scan;
    try {
      const result = await scan;
      if (!result && lifetime === this.lifetime) this.clear();
      return result;
    } catch (error) {
      if (lifetime === this.lifetime) this.clear();
      throw error;
    } finally {
      if (this.scanning === scan) this.scanning = undefined;
    }
  }

  private async readCatalog() {
    const { origin, hostname } = new URL(this.contents.getURL());
    if (origin.length > 300) return;
    const signal = AbortSignal.timeout(3000);
    const discovery = await this.run(origin, null, signal);
    if (!Array.isArray(discovery)) return;
    const [start, tools] = discovery;
    if (typeof start !== "number" || !Array.isArray(tools) || !tools.length) { this.clear(); return; }
    if (start !== this.documentStart) this.current = undefined;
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
    if (this.running || this.scanning || !page || page.name !== input.server || page.revision !== revision || !tool) return null;
    const result = await this.run(page.origin, {
      ...tool, start: this.documentStart, input: input.arguments,
    }, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
    return this.snapshot === page && typeof result === "string" ? result : null;
  }
}
