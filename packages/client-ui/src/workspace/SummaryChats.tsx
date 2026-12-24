import { Cloud, Laptop } from "lucide-react";
import { useContext } from "react";
import { CloudWorkerHost } from "../conversation/hosted/CloudWorkers.js";
import { cloudChildren, workerTitle, type CloudHost, type LocalChildLink } from "../conversation/hosted/cloudDispatch.js";
import { SectionHeading, summaryActionClass, summaryIconClass, summaryRowClass } from "./SummaryRows.js";

export interface SummaryChatProps {
  workerHost?: CloudHost | null;
  localChildren?: readonly LocalChildLink[];
}

export function SummaryChats({ workerHost, localChildren = [], close }: SummaryChatProps & { close: () => void }) {
  const context = useContext(CloudWorkerHost);
  const host = workerHost === undefined ? context : workerHost;
  const children = [
    ...localChildren.map(child => ({ ...child, icon: Laptop, location: "Local" })),
    ...(host ? cloudChildren(host).map(child => ({
      id: child.id, title: workerTitle(child), status: child.status, icon: Cloud, location: "Cloud",
      open: () => host.open(child.id),
    })) : []),
  ];
  if (!children.length) return null;
  return <section aria-label="Child chats">
    <SectionHeading>Child chats<span>{children.length}</span></SectionHeading>
    <div className="max-h-44 overflow-y-auto overscroll-contain">
      {children.map(({ id, title, status, open, icon: Icon, location }) => {
        const detail = location + " · " + status.replaceAll("_", " ");
        return <button type="button" key={id} title={title + " · " + detail}
          className={summaryRowClass + " " + summaryActionClass}
          onClick={() => { close(); open(); }}>
          <Icon className={summaryIconClass} aria-hidden />
          <span className="truncate">{title}</span><span className="sr-only">{detail}</span>
          {status === "running" && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-sky-400" />}
        </button>;
      })}
    </div>
  </section>;
}
