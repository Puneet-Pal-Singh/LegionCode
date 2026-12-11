import { useRef } from "react";
import { resizeBrowserDevice, type DevicePreview } from "./DesktopBrowserDevice";

const handles = {
  left: { x: -2, y: 0, label: "Resize viewport from left" },
  right: { x: 2, y: 0, label: "Resize viewport from right" },
  bottom: { x: 0, y: 1, label: "Resize viewport height" },
  corner: { x: 2, y: 1, label: "Resize viewport width and height" },
} as const;

export function DesktopBrowserResizeHandles({ device, scale, linked, onDevice }: {
  device: DevicePreview;
  scale: number;
  linked: boolean;
  onDevice: (device: DevicePreview) => void;
}) {
  const drag = useRef<{ id: number; x: number; y: number; device: DevicePreview; scale: number } | null>(null);
  return Object.entries(handles).map(([side, handle]) => (
    <button key={side} type="button" className="desktop-browser-device-grip" data-side={side}
      aria-label={handle.label}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, device, scale };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || start.id !== event.pointerId) return;
        const width = start.device.width + (event.clientX - start.x) * handle.x / start.scale;
        const height = start.device.height + (event.clientY - start.y) * handle.y / start.scale;
        onDevice(resizeBrowserDevice(start.device, { width, height }, linked));
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.id === event.pointerId) drag.current = null;
      }}
      onKeyDown={(event) => {
        const horizontal = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const vertical = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        const step = event.shiftKey ? 10 : 1;
        if (!(horizontal && handle.x) && !(vertical && handle.y)) return;
        event.preventDefault();
        onDevice(resizeBrowserDevice(device, {
          width: device.width + horizontal * Math.sign(handle.x) * step,
          height: device.height + vertical * handle.y * step,
        }, linked));
      }} />
  ));
}
