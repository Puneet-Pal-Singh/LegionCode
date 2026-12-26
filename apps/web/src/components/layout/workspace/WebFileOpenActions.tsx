import { useOutsideDismiss, useViewportPopoverPosition } from "@legioncode/client-ui";
import { VSCodeIcon } from "@legioncode/client-ui/files";
import { ChevronDown, Download } from "lucide-react";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SelectedFile } from "./useWorkspaceState";

// Only a branch read has a corresponding remote editor URL. A saved tool
// excerpt can belong to another repository and may include unpublished edits.
function editorUrl(file: SelectedFile) {
  if (!file.branchFile) return;
  const { repository, branch } = file.branchFile;
  if (!branch || !/^[\w.-]+\/[\w.-]+$/.test(repository)) return;
  const parts = [...repository.split("/"), "blob", branch, ...file.path.split("/")];
  if (parts.some(part => !part || part === "." || part === "..")) return;
  return "https://github.dev/" + parts.map(encodeURIComponent).join("/");
}

function downloadText(file: SelectedFile) {
  const name = file.path.split(/[\\/]/).at(-1)?.replace(/[^\w.-]/g, "_").slice(-120) || "preview";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([file.content], { type: "text/plain;charset=utf-8" }));
  link.download = /\.(md|txt)$/i.test(name) ? name : name + ".txt";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function WebFileOpenActions({ file }: { file: SelectedFile }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = useCallback(() => setOpen(false), []);
  const inside = useMemo(() => [panel], []);
  useOutsideDismiss(root, open, close, { additionalRefs: inside, escapeFocusRef: trigger });
  const style = useViewportPopoverPosition(open, root, panel, { placement: "auto", preferredWidth: 214, gap: 5 });
  const url = editorUrl(file);
  const action = "flex w-full items-center gap-2 rounded px-2 py-1.5 hover:bg-white/10";
  const toggle = () => setOpen(value => !value);
  return <div className="flex h-[26px] items-stretch overflow-hidden rounded-lg border border-white/10" ref={root}>
    {url ? <a className="grid w-6 place-items-center hover:bg-white/10" href={url} target="_blank"
      rel="noreferrer noopener" title="Open branch file in VS Code for the Web" aria-label="Open branch file in VS Code for the Web">
      <VSCodeIcon />
    </a> : <button type="button" className="grid w-6 place-items-center hover:bg-white/10" onClick={toggle}
      aria-expanded={open} aria-controls={open ? id : undefined} aria-label="Use preview in VS Code" title="Use preview in VS Code">
      <VSCodeIcon />
    </button>}
    <button ref={trigger} type="button" className="grid w-[18px] place-items-center border-l border-white/10 text-zinc-400 hover:bg-white/10"
      aria-label="Open file with" title="Open file with" aria-expanded={open} aria-controls={open ? id : undefined} onClick={toggle}>
      <ChevronDown size={13} />
    </button>
    {open && createPortal(<div ref={panel} id={id} role="group" aria-label="Open file with" style={style}
      className="z-[100] rounded-lg border border-white/10 bg-zinc-950 p-1 text-xs text-zinc-200 shadow-xl">
      {url ? <a href={url} target="_blank" rel="noreferrer noopener" className={action} onClick={close}>
        <VSCodeIcon /> VS Code for the Web
      </a> : <p className="px-2 py-1.5 leading-5 text-zinc-400">Download the displayed text and open the copy in VS Code. The preview may be partial.</p>}
      <button type="button" className={action} onClick={() => { downloadText(file); close(); }}>
        <Download size={15} /> Download displayed text
      </button>
    </div>, document.body)}
  </div>;
}
