import type { Metadata } from "next";
import Header from "@/components/layout/header";
import DownloadScene from "@/components/hero/download-scene";
import LandingHero from "@/components/hero/landing-hero";
import WorkspacePlayground from "@/components/playground/workspace-playground";
import ProductTour from "@/components/features/product-tour";
import Footer from "@/components/layout/footer";
import ProductJsonLd from "@/components/seo/product-json-ld";
import { site } from "@/lib/site";
import "./landing-motion.css";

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
      <main className="landing">
        <LandingHero />
        <WorkspacePlayground />
        <ProductTour />
        <DownloadScene />
      </main>
      <Footer />
    </div>
  );
}
