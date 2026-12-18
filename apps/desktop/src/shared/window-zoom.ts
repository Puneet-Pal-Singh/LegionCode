export { nativeSizePercent, windowZoomFactor, windowZoomPercent } from "@legioncode/client-ui/scale";

// Use the usual browser stops, including finer adjustments near 100%.
const stops = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

export function nextZoom(percent: number, direction: "in" | "out" | "reset") {
  if (direction === "reset") return 100;
  return direction === "in"
    ? stops.find(value => value > percent)
    : stops.filter(value => value < percent).at(-1);
}
