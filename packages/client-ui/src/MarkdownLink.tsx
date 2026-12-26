import { Github, Globe, Moon } from "lucide-react";
import { useId, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { createPortal } from "react-dom";
import type { ExtraProps } from "react-markdown";
import { useViewportPopoverPosition } from "./hooks/useViewportPopoverPosition.js";
import { cn } from "./classnames.js";

// Keep private documents private. Rendering a link must not fetch its favicon.
function SiteIcon({ host }: { host: string }) {
  const github = host === "github.com" || host.endsWith(".github.com");
  const covenant = host === "www.contributor-covenant.org" || host === "contributor-covenant.org";
  const Icon = github ? Github : covenant ? Moon : Globe;
  return <Icon aria-hidden="true" size="1em" fill={github ? "currentColor" : "none"}
    className={cn("mr-1 inline-block align-[-0.14em]", covenant && "text-purple-500")} />;
}

export function useMarkdownLinkPreview<T extends HTMLElement>(label: string, title?: string) {
  const [visible, setVisible] = useState(false);
  const anchor = useRef<T>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const style = useViewportPopoverPosition(visible, anchor, panel, { placement: "above", align: "auto", gap: 6 });
  const trigger = {
    ref: anchor,
    "aria-describedby": visible ? id : undefined,
    onMouseEnter: () => setVisible(true),
    onMouseLeave: () => setVisible(false),
    onFocus: () => setVisible(true),
    onBlur: () => setVisible(false),
    onKeyDown: (event: React.KeyboardEvent<T>) => { if (event.key === "Escape") setVisible(false); },
    className: "text-[#43a6ff] no-underline decoration-dotted underline-offset-2 hover:underline focus-visible:underline",
  };
  const preview = visible && createPortal(
    <div ref={panel} id={id} role="tooltip" style={style}
      className="pointer-events-none fixed z-[100] w-max rounded-md border border-white/10 bg-[#151515] px-2 py-1 text-xs leading-4 text-zinc-100 shadow-lg">
      <div className="max-w-[min(28rem,80vw)] [overflow-wrap:anywhere]">{label}</div>
      {title && title !== label && <div className="max-w-[min(28rem,80vw)] text-zinc-400 [overflow-wrap:anywhere]">{title}</div>}
    </div>, document.body);
  return { trigger, preview };
}

export function MarkdownLink({ node, href, title, className, children, ...props }:
  ComponentPropsWithoutRef<"a"> & ExtraProps) {
  void node;
  const { trigger, preview } = useMarkdownLinkPreview<HTMLAnchorElement>(href ?? "", title);
  if (!href) return <>{children}</>;
  let host = "";
  if (/^https?:\/\//i.test(href)) {
    try { host = new URL(href).hostname; } catch { return <>{children}</>; }
  }
  return <>
    <a {...props} {...trigger} href={href} target="_blank" rel="noreferrer noopener"
      data-conversation-link={host ? "" : undefined} className={cn(trigger.className, className)}>
      {host && <SiteIcon host={host} />}{children}
    </a>
    {preview}
  </>;
}
