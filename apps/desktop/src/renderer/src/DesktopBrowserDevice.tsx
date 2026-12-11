import { ChevronDown, Link2, X } from "lucide-react";
import { useState } from "react";
import { BROWSER_DEVICE_MAX, BROWSER_DEVICE_MIN, BROWSER_DEVICE_SCALE_PERCENTS, type BrowserDeviceViewport } from "../../shared/desktop-browser";

const standardDevices = {
  "iPhone SE": { width: 375, height: 667, mobile: true },
  "iPhone XR": { width: 414, height: 896, mobile: true },
  "iPhone 12 Pro": { width: 390, height: 844, mobile: true },
  "iPhone 14 Pro Max": { width: 430, height: 932, mobile: true },
  "Pixel 7": { width: 412, height: 915, mobile: true },
  "Samsung Galaxy S8+": { width: 360, height: 740, mobile: true },
  "Samsung Galaxy S20 Ultra": { width: 412, height: 915, mobile: true },
  "iPad Mini": { width: 768, height: 1024, mobile: true },
  "iPad Air": { width: 820, height: 1180, mobile: true },
  "iPad Pro": { width: 1024, height: 1366, mobile: true },
  "Surface Pro 7": { width: 912, height: 1368, mobile: false },
  "Surface Duo": { width: 540, height: 720, mobile: true },
  "Galaxy Z Fold 5": { width: 344, height: 882, mobile: true },
  "Asus Zenbook Fold": { width: 853, height: 1280, mobile: false },
  "Samsung Galaxy A51/71": { width: 412, height: 914, mobile: true },
  "Nest Hub": { width: 1024, height: 600, mobile: true },
  "Nest Hub Max": { width: 1280, height: 800, mobile: true },
} satisfies Record<string, BrowserDeviceViewport>;

const quickSizes = {
  Phone: { width: 390, height: 844, mobile: true },
  Tablet: { width: 768, height: 1024, mobile: true },
  Desktop: { width: 1280, height: 800, mobile: false },
} satisfies Record<string, BrowserDeviceViewport>;
const devices = { ...quickSizes, ...standardDevices };

export type BrowserViewportPreset = keyof typeof devices | "Fit sidebar";
export const browserViewportPresets = ["Fit sidebar", ...Object.keys(devices)] as readonly BrowserViewportPreset[];
type DevicePreset = keyof typeof devices | "Responsive";
export type DevicePreview = BrowserDeviceViewport & { preset: DevicePreset };

export function browserDevicePreset(preset: BrowserViewportPreset): DevicePreview | null {
  return preset === "Fit sidebar" ? null : { ...devices[preset], preset };
}

export const deviceDimension = (value: number) => Math.round(Math.min(BROWSER_DEVICE_MAX, Math.max(BROWSER_DEVICE_MIN, value)));

export function resizeBrowserDevice(
  device: DevicePreview, size: Partial<Pick<DevicePreview, "width" | "height">>, linked: boolean,
): DevicePreview {
  let width = deviceDimension(size.width ?? device.width);
  let height = deviceDimension(size.height ?? device.height);
  if (linked) {
    const widthScale = width / device.width;
    const heightScale = height / device.height;
    const requested = Math.abs(widthScale - 1) >= Math.abs(heightScale - 1) ? widthScale : heightScale;
    const lower = BROWSER_DEVICE_MIN / Math.min(device.width, device.height);
    const upper = BROWSER_DEVICE_MAX / Math.max(device.width, device.height);
    const scale = Math.min(upper, Math.max(lower, requested));
    width = deviceDimension(device.width * scale);
    height = deviceDimension(device.height * scale);
  }
  return width === device.width && height === device.height
    ? device : { preset: "Responsive", mobile: false, width, height };
}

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

export function DesktopBrowserDevice({
  device, disabled, linked, scalePercent, onLinked, onScale, onDevice, onClose,
}: {
  device: DevicePreview;
  disabled: boolean;
  linked: boolean;
  scalePercent: number | null;
  onLinked: (linked: boolean) => void;
  onScale: (percent: number | null) => void;
  onDevice: (device: DevicePreview) => void;
  onClose: () => void;
}) {
  const resize = (axis: "width" | "height", value: number) =>
    onDevice(resizeBrowserDevice(device, { [axis]: value }, linked));
  return <fieldset className="desktop-browser-device-toolbar" aria-label="Device toolbar" disabled={disabled}>
    <label className="desktop-browser-device-picker">
      <span>Dimensions</span>
      <span className="desktop-browser-device-select">
        <select aria-label="Device preset" value={device.preset} onChange={(event) => {
          const preset = event.currentTarget.value as DevicePreset;
          onDevice(preset === "Responsive" ? { ...device, preset, mobile: false } : { ...devices[preset], preset });
        }}>
          <option>Responsive</option>
          {Object.keys(quickSizes).map((name) => <option key={name}>{name}</option>)}
          <optgroup label="Device presets">
            {Object.entries(standardDevices).map(([name, { width, height }]) => (
              <option key={name} value={name}>{name} · {width} × {height}</option>
            ))}
          </optgroup>
        </select>
        <ChevronDown size={13} aria-hidden="true" />
      </span>
    </label>
    <div className="desktop-browser-device-dimensions">
      <Dimension label="Viewport width" value={device.width} onResize={(value) => resize("width", value)} />
      <span aria-hidden="true">×</span>
      <Dimension label="Viewport height" value={device.height} onResize={(value) => resize("height", value)} />
    </div>
    <button type="button" className="desktop-sidebar-tab-action" aria-label="Lock aspect ratio"
      title={linked ? "Unlock width and height" : "Keep width and height in proportion"}
      aria-pressed={linked} onClick={() => onLinked(!linked)}>
      <Link2 size={16} aria-hidden="true" />
    </button>
    <button type="button" className="desktop-sidebar-tab-action" aria-label="Rotate viewport" title="Rotate viewport"
      onClick={() => onDevice({ ...device, width: device.height, height: device.width })}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M11 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v4M8 6h2" />
        <path d="M13 10l-3 3 3 3m-3-3h7a4 4 0 0 1 0 8h-2" />
      </svg>
    </button>
    <span className="desktop-browser-device-select desktop-browser-device-scale">
      <select aria-label="Preview scale" title="Scale device preview" value={scalePercent ?? "fit"}
        onChange={(event) => {
          const value = event.currentTarget.value;
          onScale(value === "fit" ? null : Number(value));
        }}>
        <option value="fit">Fit</option>
        {BROWSER_DEVICE_SCALE_PERCENTS.map((percent) => <option key={percent} value={percent}>{percent}%</option>)}
      </select>
      <ChevronDown size={13} aria-hidden="true" />
    </span>
    <button type="button" className="desktop-sidebar-tab-action desktop-browser-device-close"
      aria-label="Close device toolbar" title="Close device toolbar" onClick={onClose}><X size={16} /></button>
  </fieldset>;
}
