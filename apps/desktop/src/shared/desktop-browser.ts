import { z } from "zod";
import { BrowserPointSchema } from "./browser-annotation";

export const BROWSER_COMMAND_CHANNEL = "desktop:browser-command";
export const BROWSER_EVENT_CHANNEL = "desktop:browser-event";
export const BROWSER_TAB_LIMIT = 8;
export const BROWSER_ZOOM_MIN = 50;
export const BROWSER_ZOOM_MAX = 200;
export const BROWSER_DEVICE_MIN = 160;
export const BROWSER_DEVICE_MAX = 2560;
export const BROWSER_DEVICE_SCALE_PERCENTS = [50, 75, 100, 125, 150, 200] as const;

const zoomPercent = z.number().int().min(BROWSER_ZOOM_MIN).max(BROWSER_ZOOM_MAX);

const id = z.string().uuid();
export const BrowserScreenshotSchema = z.string().max(28_000_000).startsWith("data:image/png;base64,");
export const BrowserUrlSchema = z.string().max(4_096).refine((value) => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Enter a web address using HTTP or HTTPS.");

// Only a canonical, unauthenticated loopback URL from the open preview tab.
export const LocalPreviewUrlSchema = BrowserUrlSchema.refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "http:" && Number(url.port) >= 1024 &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    value === url.origin + url.pathname;
});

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

// In the combined launcher, common filenames keep their Files behavior.
const workspaceFilename = /\.(?:css|csv|env|go|html|java|js|json|jsx|lock|md|mdx|png|py|rs|sh|sql|svg|toml|ts|tsx|txt|vue|yaml|yml)$/i;

export function isSidebarBrowserAddress(input: string): boolean {
  if (explicitWebUrl.test(input) || localAddress.test(input)) return true;
  const host = domainAddress.exec(input)?.[0];
  return Boolean(host && (input.length > host.length || !workspaceFilename.test(host)) && browserAddress(input));
}

const coordinate = z.number().finite().min(0).max(16_384);
const bounds = z.object({ x: coordinate, y: coordinate, width: coordinate, height: coordinate }).strict();

const deviceDimension = z.number().int().min(BROWSER_DEVICE_MIN).max(BROWSER_DEVICE_MAX);
const deviceViewport = z.object({
  width: deviceDimension, height: deviceDimension, mobile: z.boolean(),
  scalePercent: zoomPercent.optional(),
}).strict();
export type BrowserDeviceViewport = z.infer<typeof deviceViewport>;

export const BrowserCommandSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("open"), id, url: BrowserUrlSchema.optional(), zoom: zoomPercent.optional() }).strict(),
  z.object({ operation: z.literal("navigate"), id, url: BrowserUrlSchema }).strict(),
  z.object({ operation: z.literal("layout"), id, bounds: bounds.nullable(), device: deviceViewport.nullable().optional() }).strict(),
  z.object({ operation: z.literal("back"), id }).strict(),
  z.object({ operation: z.literal("forward"), id }).strict(),
  z.object({ operation: z.literal("reload"), id }).strict(),
  z.object({ operation: z.literal("hard-reload"), id }).strict(),
  z.object({ operation: z.literal("devtools"), id }).strict(),
  z.object({ operation: z.literal("zoom"), id, percent: zoomPercent }).strict(),
  z.object({ operation: z.literal("find"), id, query: z.string().min(1).max(256), direction: z.enum(["start", "previous", "next"]) }).strict(),
  z.object({ operation: z.literal("stop-find"), id }).strict(),
  z.object({ operation: z.literal("capture"), id }).strict(),
  z.object({ operation: z.literal("compare-preview"), id, url: LocalPreviewUrlSchema }).strict(),
  z.object({ operation: z.literal("inspect-element"), id, point: BrowserPointSchema, url: BrowserUrlSchema }).strict(),
  z.object({ operation: z.literal("save-screenshot"), id, png: BrowserScreenshotSchema }).strict(),
  z.object({ operation: z.literal("copy-screenshot-path"), id }).strict(),
  z.object({ operation: z.literal("reveal-screenshot"), id }).strict(),
  z.object({ operation: z.literal("close"), id }).strict(),
]);

export const BrowserEventSchema = z.object({
  id, url: BrowserUrlSchema.nullable(), title: z.string().max(500),
  loading: z.boolean(), canGoBack: z.boolean(), canGoForward: z.boolean(),
  error: z.enum(["load", "crash"]).nullable(), zoom: zoomPercent,
  find: z.object({ query: z.string().max(256), active: z.number().int().nonnegative(), matches: z.number().int().nonnegative() }).nullable(),
  findShortcut: z.number().int().nonnegative(),
}).strict();

export type BrowserCommand = z.infer<typeof BrowserCommandSchema>;
export type BrowserEvent = z.infer<typeof BrowserEventSchema>;
