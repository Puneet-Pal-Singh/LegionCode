import type { WebContents } from "electron";
import {
  BrowserElementSchema, browserStyleFields, type BrowserElement, type BrowserPoint,
} from "../shared/browser-annotation";

const inspectionWorld = 1004;

// This fixed program runs in an isolated guest world. No renderer-provided code
// or arbitrary DOM queries cross the Desktop browser bridge.
function inspectPoint(point: BrowserPoint, properties: readonly string[]): BrowserElement | null {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const x = point.x * width;
  const y = point.y * height;
  let element = document.elementFromPoint(x, y);
  while (element?.shadowRoot) {
    const target = element.shadowRoot.elementFromPoint(x, y);
    if (!target || target === element) break;
    element = target;
  }
  if (!element || element === document.body || element === document.documentElement) return null;
  const rect = element.getBoundingClientRect();
  const clip = (value: number) => Math.max(0, Math.min(1, value));
  const left = clip(rect.left / width);
  const top = clip(rect.top / height);
  const style = window.getComputedStyle(element);
  const describe = (node: Element) => node.localName +
    (node.id ? "#" + CSS.escape(node.id.slice(0, 70)) : "") +
    [...node.classList].slice(0, 2).map((name) => "." + CSS.escape(name.slice(0, 50))).join("");
  return {
    selector: [element.parentElement, element].filter((node): node is Element => Boolean(node))
      .map(describe).join(" > ").slice(0, 240),
    region: { x: left, y: top, width: clip(rect.right / width) - left, height: clip(rect.bottom / height) - top },
    styles: Object.fromEntries(properties.map((name) => [name, style.getPropertyValue(name).slice(0, 160)])),
  };
}

export async function inspectBrowserElement(contents: WebContents, point: BrowserPoint): Promise<BrowserElement | null> {
  const code = `(${inspectPoint.toString()})(${JSON.stringify(point)},${JSON.stringify(browserStyleFields.map(([name]) => name))})`;
  const result: unknown = await contents.executeJavaScriptInIsolatedWorld(inspectionWorld, [{ code }]);
  return BrowserElementSchema.nullable().parse(result);
}
