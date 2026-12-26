// Browser zoom (including Electron's native zoom) is already accounted for by
// DOM coordinates. Only undo the document's CSS zoom for CSS lengths.
export function layoutScale() {
  return document.documentElement.currentCSSZoom ?? (Number(document.documentElement.style.zoom) || 1);
}

export function layoutViewport() {
  const scale = layoutScale();
  return { width: window.innerWidth / scale, height: window.innerHeight / scale };
}

export function layoutRect(element: Element) {
  const rect = element.getBoundingClientRect();
  const scale = layoutScale();
  return {
    left: rect.left / scale, right: rect.right / scale,
    top: rect.top / scale, bottom: rect.bottom / scale,
    width: rect.width / scale, height: rect.height / scale,
  };
}
