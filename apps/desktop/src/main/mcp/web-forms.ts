// Serialized as a fixed function into the guest's isolated world. No page-provided
// code or Electron APIs cross the boundary. Form values are never read back.
export async function pageTools(
  origin: string,
  call: { start: number; name: string; schema: string; description: string; input: Record<string, unknown> } | null,
  signal: AbortSignal,
) {
  if (!window.isSecureContext || location.origin !== origin || window.top !== window) return null;
  if (call && performance.timeOrigin !== call.start) return null;
  type NativeTool = { name: string; description: string; inputSchema?: string | object; origin?: string };
  type Consumer = {
    getTools?(): Promise<NativeTool[]>;
    listTools?(): NativeTool[];
    executeTool(tool: NativeTool | string, args: string | Record<string, unknown>, options?: { signal: AbortSignal }): Promise<unknown>;
  };
  type Surface = { modelContext?: Consumer; modelContextTesting?: Consumer };
  const doc = document as Document & Surface;
  const nav = navigator as Navigator & Surface;
  const consumer = [doc.modelContext, nav.modelContext, doc.modelContextTesting, nav.modelContextTesting]
    .find(c => c?.executeTool && (c.getTools || c.listTools));
  const tools: { name: string; description: string; schema: string }[] = [];
  const executions = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const add = (name: string, description: string, schema: string, execute: (args: Record<string, unknown>) => Promise<unknown>) => {
    if (!/^[\w.-]{1,128}$/.test(name) || tools.length >= 32 || schema.length > 16000) return;
    if (executions.has(name)) return;
    tools.push({ name, description: (origin + " · " + description).slice(0, 512), schema });
    executions.set(name, execute);
  };

  if (consumer) {
    let native: NativeTool[] = [];
    try {
      native = consumer.getTools ? await consumer.getTools() : consumer.listTools?.() ?? [];
    } catch { /* A disabled native surface may still expose declarative forms. */ }
    signal.throwIfAborted();
    for (const tool of native.slice(0, 32)) {
      if (tool.origin && tool.origin !== origin) continue;
      let schema: unknown = tool.inputSchema;
      if (typeof schema === "string") {
        try { schema = JSON.parse(schema); } catch { continue; }
      }
      // Modern getTools accepts an object and a Tool handle. Older consumers
      // expose schemas as strings. Choose once, never replay an invocation.
      add(tool.name, tool.description, JSON.stringify(schema ?? { type: "object" }),
        args => consumer.getTools
          ? consumer.executeTool(tool, typeof tool.inputSchema === "string" ? JSON.stringify(args) : args,
            { signal: AbortSignal.any([signal, AbortSignal.timeout(29000)]) })
          : consumer.executeTool(tool.name, JSON.stringify(args)));
    }
  }

  // Chromium versions without a WebMCP consumer can still offer explicitly
  // annotated forms. Prepare fields for human review, never submit them.
  const forms = document.querySelectorAll<HTMLFormElement>("form[toolname][tooldescription]");
  for (const form of Array.from(forms).slice(0, 32)) {
    const name = form.getAttribute("toolname") ?? "";
    const description = form.getAttribute("tooldescription")?.trim();
    if (!description || form.closest("[inert], [hidden]") || !form.getClientRects().length) continue;
    const fields = Array.from(form.elements).filter((el): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) &&
      !(el instanceof HTMLInputElement && ["hidden", "submit", "reset", "button", "image"].includes(el.type)) &&
      Boolean(el.name) && !el.matches(":disabled, [readonly]") && el.getClientRects().length > 0);
    if (!fields.length || fields.length > 32 || new Set(fields.map(f => f.name)).size !== fields.length ||
        fields.some(f => f.name.length > 100 || /password|secret|token|cc-|credit.card|one-time-code/i.test(f.name + " " + f.autocomplete) ||
          (f instanceof HTMLInputElement && !["text","search","url","email","tel","number","date","checkbox"].includes(f.type)) ||
          (f instanceof HTMLSelectElement && f.multiple))) continue;
    const schema = JSON.stringify({
      type: "object",
      properties: Object.fromEntries(fields.map(field => [field.name, {
        type: field.type === "checkbox" ? "boolean" : "string",
        description: (field.getAttribute("toolparamdescription") ?? "").slice(0, 220),
        ...(field instanceof HTMLSelectElement ? { enum: Array.from(field.options).slice(0, 64).map(option => option.value) } : {}),
      }])),
      required: fields.filter(f => f.required).map(f => f.name),
      additionalProperties: false,
    });
    add(name, "Fill for review only. " + description, schema, async args => {
      if (Object.keys(args).some(key => !fields.some(f => f.name === key))) return null;
      for (const field of fields) {
        if (!Object.hasOwn(args, field.name)) { if (field.required) return null; continue; }
        const value = args[field.name];
        if (field.type === "checkbox" ? typeof value !== "boolean" : typeof value !== "string") return null;
        if (field instanceof HTMLSelectElement && !Array.from(field.options).some(option => option.value === value)) return null;
      }
      for (const field of fields) {
        if (!Object.hasOwn(args, field.name)) continue;
        if (field instanceof HTMLInputElement && field.type === "checkbox") field.checked = Boolean(args[field.name]);
        else field.value = String(args[field.name]);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
      }
      form.scrollIntoView({ block: "center" });
      return "Fields prepared. Ask the user to review and submit the form in the browser tab.";
    });
  }
  signal.throwIfAborted();
  if (!call) return [performance.timeOrigin, JSON.stringify(tools).length <= 48000 ? tools : []];
  const current = tools.find(t => t.name === call.name);
  if (!current || current.schema !== call.schema || current.description !== call.description || location.origin !== origin) return null;
  const result = await executions.get(call.name)!(call.input);
  if (result == null) return null;
  const text = typeof result === "string" ? result : JSON.stringify(result);
  return text.slice(0, 24000);
}
