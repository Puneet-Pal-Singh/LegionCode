import { Minus, Plus, RotateCcw } from "lucide-react";
import { BROWSER_ZOOM_MAX, BROWSER_ZOOM_MIN } from "../../shared/desktop-browser";

export function DesktopBrowserOptions({
  id, zoom, hasAddress, hasPreview, onFind, onReload, onDevTools, onZoom, onClose, deviceVisible, onToggleDevice,
}: {
  id: string;
  zoom: number;
  hasAddress: boolean;
  hasPreview: boolean;
  onFind: () => void;
  deviceVisible: boolean;
  onToggleDevice: () => void;
  onReload: () => void;
  onDevTools: () => void;
  onZoom: (percent: number) => void;
  onClose: () => void;
}) {
  return (
    <div id={id} className="desktop-browser-options" role="group" aria-label="Browser options"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}>
      <button type="button" className="desktop-browser-options-shortcut" disabled={!hasPreview} onClick={onFind}>
        Find in page <kbd>{navigator.platform.startsWith("Mac") ? "⌘F" : "Ctrl+F"}</kbd>
      </button>
      <button type="button" disabled={!hasAddress} onClick={onReload}>Hard reload</button>
      <button type="button" disabled={!hasPreview} onClick={onDevTools}>Open DevTools</button>
      <button type="button" onClick={onToggleDevice}>{deviceVisible ? "Hide device toolbar" : "Show device toolbar"}</button>
      <div className="desktop-browser-zoom">
        <span>Zoom</span>
        <div className="desktop-browser-zoom-steps">
          <button type="button" aria-label="Zoom out" title="Zoom out" disabled={!hasPreview || zoom <= BROWSER_ZOOM_MIN}
            onClick={() => onZoom(Math.max(zoom - 10, BROWSER_ZOOM_MIN))}><Minus size={13} /></button>
          <output aria-live="polite">{zoom}%</output>
          <button type="button" aria-label="Zoom in" title="Zoom in" disabled={!hasPreview || zoom >= BROWSER_ZOOM_MAX}
            onClick={() => onZoom(Math.min(zoom + 10, BROWSER_ZOOM_MAX))}><Plus size={13} /></button>
        </div>
        <button type="button" aria-label="Reset zoom" title="Reset zoom" disabled={!hasPreview || zoom === 100}
          onClick={() => onZoom(100)}><RotateCcw size={13} /></button>
      </div>
    </div>
  );
}
