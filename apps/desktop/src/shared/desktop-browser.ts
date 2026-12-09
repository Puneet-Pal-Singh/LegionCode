import { z } from "zod";

export const BROWSER_COMMAND_CHANNEL = "desktop:browser-command";
export const BROWSER_EVENT_CHANNEL = "desktop:browser-event";
export const BROWSER_TAB_LIMIT = 8;

const id = z.string().uuid();
export const BrowserUrlSchema = z.string().max(4_096).refine((value) => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Enter a web address using HTTP or HTTPS.");

const localAddress = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=$|[:/?#])/i;
const explicitWebUrl = /^https?:\/\//i;
const domainAddress = /^(?:[a-z\d-]+\.)+[a-z\d-]+(?=$|[:/?#])/i;

export function browserAddress(value: string): string | null {
  const input = value.trim();
  const candidate = explicitWebUrl.test(input) ? input
    : localAddress.test(input) ? `http://${input}`
    : domainAddress.test(input) ? `https://${input}` : null;
  if (!candidate || !BrowserUrlSchema.safeParse(candidate).success) return null;
  return new URL(candidate).href;
}

export function isSidebarBrowserAddress(input: string): boolean {
  return explicitWebUrl.test(input) || localAddress.test(input);
}

const coordinate = z.number().finite().min(0).max(16_384);
const bounds = z.object({ x: coordinate, y: coordinate, width: coordinate, height: coordinate }).strict();

export const BrowserCommandSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("open"), id, url: BrowserUrlSchema.optional() }).strict(),
  z.object({ operation: z.literal("navigate"), id, url: BrowserUrlSchema }).strict(),
  z.object({ operation: z.literal("layout"), id, bounds: bounds.nullable() }).strict(),
  z.object({ operation: z.literal("back"), id }).strict(),
  z.object({ operation: z.literal("forward"), id }).strict(),
  z.object({ operation: z.literal("reload"), id }).strict(),
  z.object({ operation: z.literal("close"), id }).strict(),
]);

export const BrowserEventSchema = z.object({
  id, url: BrowserUrlSchema.nullable(), title: z.string().max(500),
  loading: z.boolean(), canGoBack: z.boolean(), canGoForward: z.boolean(),
  error: z.enum(["load", "crash"]).nullable(),
}).strict();

export type BrowserCommand = z.infer<typeof BrowserCommandSchema>;
export type BrowserEvent = z.infer<typeof BrowserEventSchema>;
