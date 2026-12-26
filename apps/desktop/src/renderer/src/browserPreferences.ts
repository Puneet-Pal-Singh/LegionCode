import { BROWSER_ZOOM_MAX, BROWSER_ZOOM_MIN, browserAddress } from "../../shared/desktop-browser";
import { browserViewportPresets, type BrowserViewportPreset } from "./DesktopBrowserDevice";

export const browserSearchProviders = {
  none: { label: "URLs only" },
  duckduckgo: { label: "DuckDuckGo", url: "https://duckduckgo.com/" },
  google: { label: "Google", url: "https://www.google.com/search" },
  bing: { label: "Bing", url: "https://www.bing.com/search" },
} as const;

type SearchProvider = keyof typeof browserSearchProviders;
export type BrowserPreferences = { search: SearchProvider; viewport: BrowserViewportPreset; zoom: number };

const changeEvent = "legioncode:browser-preferences-changed";
const storageKey = "legioncode.desktop.browser.preferences";
export const defaultBrowserPreferences: BrowserPreferences = { search: "none", viewport: "Fit sidebar", zoom: 100 };

export function readBrowserPreferences(): BrowserPreferences {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey) ?? "null") as Partial<BrowserPreferences> | null;
    if (!value) return defaultBrowserPreferences;
    const { search, viewport, zoom } = value;
    return {
      search: search && Object.hasOwn(browserSearchProviders, search) ? search : defaultBrowserPreferences.search,
      viewport: viewport && browserViewportPresets.includes(viewport) ? viewport : defaultBrowserPreferences.viewport,
      zoom: typeof zoom === "number" && Number.isInteger(zoom) && zoom >= BROWSER_ZOOM_MIN && zoom <= BROWSER_ZOOM_MAX
        ? zoom : defaultBrowserPreferences.zoom,
    };
  } catch {
    return defaultBrowserPreferences;
  }
}

export function writeBrowserPreferences(value: BrowserPreferences) {
  window.localStorage.setItem(storageKey, JSON.stringify(value));
  window.dispatchEvent(new Event(changeEvent));
}

export function subscribeBrowserPreferences(refresh: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) refresh();
  };
  window.addEventListener(changeEvent, refresh);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(changeEvent, refresh);
    window.removeEventListener("storage", onStorage);
  };
}

export function restoreBrowserPreferences() {
  writeBrowserPreferences(defaultBrowserPreferences);
}

export function browserDestination(input: string, provider: SearchProvider): string | null {
  const address = browserAddress(input);
  if (address) return address;
  const query = input.trim();
  if (provider === "none" || !query || query.length > 500) return null;
  // A rejected address or local path must not be turned into a web search.
  if (/^[a-z][a-z\d+.-]*:|^[./~\\]|[@\\/]/i.test(query)) return null;
  const url = new URL(browserSearchProviders[provider].url);
  url.searchParams.set("q", query);
  return url.href;
}
