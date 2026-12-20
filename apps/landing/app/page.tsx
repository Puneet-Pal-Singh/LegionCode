import type { Metadata } from "next";
import Header from "@/components/layout/header";
import LandingHero from "@/components/hero/landing-hero";
import WorkspacePlayground from "@/components/playground/workspace-playground";
import ProductTour from "@/components/features/product-tour";
import Footer from "@/components/layout/footer";
import ProductJsonLd from "@/components/seo/product-json-ld";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: {
    absolute: "LegionCode | Open-source coding agents for Mac and Cloud",
  },
  description: site.description,
};

export default function Page() {
  return (
    <div className="min-h-screen overflow-x-clip bg-black font-sans text-zinc-100 antialiased">
      <ProductJsonLd />
      <Header />
      <main>
        <div className="bg-[radial-gradient(ellipse_at_50%_36%,#192850,transparent_65%)]">
          <LandingHero />
          <p className="mb-3 text-center text-xs text-zinc-300">
            Workspace demo{" "}
            <span className="hidden lg:inline">
              {" "}
              · Select a task or file to explore the diff
            </span>
          </p>
          <WorkspacePlayground />
        </div>
        <ProductTour />
      </main>
      <Footer />
    </div>
  );
}
