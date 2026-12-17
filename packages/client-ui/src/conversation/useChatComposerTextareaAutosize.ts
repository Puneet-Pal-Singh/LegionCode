import { useEffect, type RefObject } from "react";

const nativeSizing = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");

function resize(textarea: HTMLTextAreaElement, hasInput: boolean): void {
  textarea.style.height = "auto";
  textarea.style.height = `${Math.min(textarea.scrollHeight, hasInput ? 200 : 400)}px`;
}

/** Older browsers need manual sizing. Keep the width observer alive across keystrokes. */
export function useChatComposerTextareaAutosize(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  input: string,
  hasInput: boolean,
  isHidden: boolean,
): void {
  useEffect(() => {
    if (nativeSizing || isHidden) return;
    const textarea = textareaRef.current;
    if (textarea) resize(textarea, hasInput);
  }, [textareaRef, input, hasInput, isHidden]);

  useEffect(() => {
    if (nativeSizing || isHidden || typeof ResizeObserver === "undefined") return;
    const textarea = textareaRef.current;
    if (!textarea) return;

    let observedWidth: number | undefined;
    let frame: number | null = null;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width === observedWidth) return;
      observedWidth = entry.contentRect.width;
      if (frame !== null) cancelAnimationFrame(frame);
      // Keep height writes outside the observer delivery cycle. Height-only
      // notifications must not schedule another resize.
      frame = requestAnimationFrame(() => {
        frame = null;
        resize(textarea, hasInput);
      });
    });
    observer.observe(textarea);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [textareaRef, hasInput, isHidden]);
}
