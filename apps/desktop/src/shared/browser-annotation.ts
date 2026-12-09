import { z } from "zod";

export const browserStyleFields = [
  ["font-family", "Font"], ["font-size", "Font size"], ["font-weight", "Font weight"], ["line-height", "Line height"],
  ["color", "Text color"], ["background-color", "Background"], ["opacity", "Opacity"],
  ["border-radius", "Radius"], ["border-top-color", "Border color"], ["border-top-width", "Border width"],
  ["width", "Width"], ["height", "Height"], ["padding", "Padding"], ["margin", "Margin"], ["gap", "Gap"],
] as const;

const ratio = z.number().min(0).max(1);
export const BrowserPointSchema = z.object({ x: ratio, y: ratio }).strict();
export const BrowserRegionSchema = BrowserPointSchema.extend({ width: ratio, height: ratio });
const property = z.enum([
  "font-family", "font-size", "font-weight", "line-height", "color", "background-color", "opacity",
  "border-radius", "border-top-color", "border-top-width", "width", "height", "padding", "margin", "gap",
]);
export const BrowserStylesSchema = z.record(property, z.string().max(160));
export const BrowserElementSchema = z.object({
  selector: z.string().max(240),
  region: BrowserRegionSchema,
  styles: BrowserStylesSchema,
}).strict();

export type BrowserPoint = z.infer<typeof BrowserPointSchema>;
export type BrowserRegion = z.infer<typeof BrowserRegionSchema>;
export type BrowserElement = z.infer<typeof BrowserElementSchema>;
export type BrowserStyles = z.infer<typeof BrowserStylesSchema>;
