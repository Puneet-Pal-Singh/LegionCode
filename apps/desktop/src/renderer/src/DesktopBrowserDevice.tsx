import { Link2, RotateCw, X } from "lucide-react";
import { useState } from "react";
import { BROWSER_DEVICE_MAX, BROWSER_DEVICE_MIN, type BrowserDeviceViewport } from "../../shared/desktop-browser";

const devices = {
  Phone: { width: 390, height: 844, mobile: true },
  Tablet: { width: 768, height: 1024, mobile: true },
  Desktop: { width: 1280, height: 800, mobile: false },
} satisfies Record<string, BrowserDeviceViewport>;

export type BrowserViewportPreset = keyof typeof devices | "Fit sidebar";
export const browserViewportPresets: readonly BrowserViewportPreset[] = ["Fit sidebar", "Phone", "Tablet", "Desktop"];
type DevicePreset = keyof typeof devices | "Responsive";
export type DevicePreview = BrowserDeviceViewport & { preset: DevicePreset };

export function browserDevicePreset(preset: BrowserViewportPreset): DevicePreview | null {
  return preset === "Fit sidebar" ? null : { ...devices[preset], preset };
}

export const deviceDimension = (value: number) => Math.round(Math.min(BROWSER_DEVICE_MAX, Math.max(BROWSER_DEVICE_MIN, value)));

function Dimension({ label, value, onResize }: { label: string; value: number; onResize: (value: number) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  return <input type="text" inputMode="numeric" aria-label={label} value={editing ?? value}
    maxLength={4} onFocus={(event) => event.currentTarget.select()}
    onChange={(event) => setEditing(event.currentTarget.value.replace(/\D/g, ""))}
    onBlur={() => {
      if (editing) onResize(deviceDimension(Number(editing)));
      setEditing(null);
    }}
    onKeyDown={(event) => {
      if (event.key === "Enter") event.currentTarget.blur();
      if (event.key === "Escape") setEditing(null);
    }} />;
}

export function DesktopBrowserDevice({ device, disabled, onDevice, onClose }: {
  device: DevicePreview;
  disabled: boolean;
  onDevice: (device: DevicePreview) => void;
  onClose: () => void;
}) {
  const [linked, setLinked] = useState(false);
  const resize = (axis: "width" | "height", value: number) => {
    if (value === device[axis]) return;
    const other = axis === "width" ? "height" : "width";
    const next = linked ? deviceDimension(device[other] * value / device[axis]) : device[other];
    onDevice({ ...device, preset: "Responsive", mobile: false, [axis]: value, [other]: next });
  };
  return <fieldset className="desktop-browser-device-toolbar" aria-label="Device toolbar" disabled={disabled}>
    <select aria-label="Device preset" value={device.preset} onChange={(event) => {
      const preset = event.currentTarget.value as DevicePreset;
      onDevice(preset === "Responsive" ? { ...device, preset, mobile: false } : { ...devices[preset], preset });
    }}>
      <option>Responsive</option>
      <option>Phone</option>
      <option>Tablet</option>
      <option>Desktop</option>
    </select>
    <div className="desktop-browser-device-dimensions">
      <Dimension label="Viewport width" value={device.width} onResize={(value) => resize("width", value)} />
      <span aria-hidden="true">×</span>
      <Dimension label="Viewport height" value={device.height} onResize={(value) => resize("height", value)} />
    </div>
    <button type="button" className="desktop-sidebar-tab-action" aria-label="Lock aspect ratio" title="Lock aspect ratio"
      aria-pressed={linked} onClick={() => setLinked(!linked)}><Link2 size={16} /></button>
    <button type="button" className="desktop-sidebar-tab-action" aria-label="Rotate viewport" title="Rotate viewport"
      onClick={() => onDevice({ ...device, width: device.height, height: device.width })}><RotateCw size={16} /></button>
    <button type="button" className="desktop-sidebar-tab-action desktop-browser-device-close"
      aria-label="Close device toolbar" title="Close device toolbar" onClick={onClose}><X size={16} /></button>
  </fieldset>;
}
