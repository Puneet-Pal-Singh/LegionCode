import { BrowserWindow, Menu, type MenuItemConstructorOptions } from "electron";
import { nextZoom, windowZoomFactor, windowZoomPercent } from "../shared/window-zoom";

// Electron's stock Reset Zoom goes to native scale, which is 110% in Desktop.
function zoomWindow(direction: "in" | "out" | "reset") {
  const contents = BrowserWindow.getFocusedWindow()?.webContents;
  if (!contents || contents.isDestroyed()) return;
  const percent = nextZoom(windowZoomPercent(contents.getZoomFactor()), direction);
  if (percent !== undefined) contents.setZoomFactor(windowZoomFactor(percent));
}

/** Native entry points dispatch intent; the renderer retains explicit grant confirmation. */
export function installDesktopApplicationMenu(onOpenFolder: () => void, onSetupLocalExecution?: () => void): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin"
      ? [{ role: "appMenu" as const }]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "Open Folder…",
          accelerator: "CmdOrCtrl+O",
          click: () => onOpenFolder(),
        },
        ...(onSetupLocalExecution ? [{
          label: "Set Up Local Execution…",
          click: () => onSetupLocalExecution(),
        }] : []),
        { type: "separator" },
        { role: process.platform === "darwin" ? "close" : "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { label: "Reset Zoom", accelerator: "CmdOrCtrl+0", click: () => zoomWindow("reset") },
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: () => zoomWindow("in") },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => zoomWindow("out") },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
