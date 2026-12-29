import { CloudMotion } from "@legioncode/client-ui/cloud-motion";
import { GetStarted } from "./landing-hero";

export default function DownloadScene() {
  return (
    <section
      id="download"
      aria-labelledby="download-heading"
      className="scroll-mt-16 overflow-hidden border-t border-white/10 bg-black"
    >
      <div className="relative mx-auto flex max-w-[1312px] flex-col items-center px-5 pb-16 sm:px-10 md:min-h-[clamp(440px,46vw,660px)] md:flex-row md:py-12">
        <CloudMotion className="pointer-events-none aspect-[1.4] w-[105%] md:absolute md:top-[5%] md:right-0 md:h-full md:w-[48%] min-[860px]:w-[52%] lg:w-[59%]" />
        <div className="w-full max-md:text-center md:w-auto">
          <h2
            id="download-heading"
            className="text-[clamp(1.875rem,9vw,2.375rem)] lg:text-[clamp(2.375rem,4vw,4.25rem)] leading-[1.03] font-[480] tracking-[-0.055em] text-white"
          >
            Get started with
            <br />
            LegionCode<span className="desktop-cta:hidden"> Cloud</span>
          </h2>
          <GetStarted align="left" />
        </div>
      </div>
    </section>
  );
}
