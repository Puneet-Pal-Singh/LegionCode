import type { Metadata } from "next";
import { renderDocPage } from "@/app/[slug]/page";

export const metadata: Metadata = {
  title: "Start with LegionCode",
  description:
    "Choose a workspace, connect a coding agent and review your first change.",
  alternates: { canonical: "/docs/" },
};

export default function DocsHomePage() {
  return renderDocPage("overview");
}
