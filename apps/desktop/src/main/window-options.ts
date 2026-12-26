import type { BrowserWindowConstructorOptions } from "electron";
import { windowZoomFactor } from "../shared/window-zoom";

export function createWindowOptions(
  preloadPath: string,
): BrowserWindowConstructorOptions {
  return {
    width: 960,
    height: 640,
    minWidth: 640,
    minHeight: 480,
    show: false,
    backgroundColor: "#000000",
    webPreferences: {
      preload: preloadPath,
      zoomFactor: windowZoomFactor(100),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
}
