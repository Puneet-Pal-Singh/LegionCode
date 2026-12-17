import { useLayoutEffect, type ReactNode } from "react";
import { MotionConfig } from "framer-motion";
import { useDevicePreferences } from "./devicePreferences.js";

/** Apply appearance to portals as well as the workspace, before first paint. */
export function DeviceAppearance({ children }: { children: ReactNode }) {
  const { theme, interfaceSize, codeSize, codeFont, reduceMotion, wrapCode, chatWidth, diffColors } = useDevicePreferences();
  useLayoutEffect(() => {
    const root = document.documentElement;
    Object.assign(root.dataset, {
      lcTheme: theme, lcCodeFont: codeFont, lcMotion: reduceMotion ? "reduce" : "system",
      lcWrapCode: String(wrapCode), lcChatWidth: chatWidth, lcDiffColors: diffColors,
    });
    root.style.setProperty("--lc-interface-size", interfaceSize + "px");
    if (codeSize === "default") root.style.removeProperty("--lc-preferred-code-size");
    else root.style.setProperty("--lc-preferred-code-size", codeSize + "px");
  }, [theme, interfaceSize, codeSize, codeFont, reduceMotion, wrapCode, chatWidth, diffColors]);
  return <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>{children}</MotionConfig>;
}
