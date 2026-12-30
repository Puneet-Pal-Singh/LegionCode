import { ArrowRight, Check, Cloud, Laptop } from "lucide-react";
import DesktopDownload from "@/components/desktop-download";
import Footer from "@/components/layout/footer";
import Header from "@/components/layout/header";

export const metadata = {
  title: "Pricing",
  description:
    "Compare free LegionCode Desktop with managed Cloud execution and see how model providers bill for usage.",
  alternates: { canonical: "/pricing/" },
};

const options = [
  {
    name: "Desktop",
    Icon: Laptop,
    price: "Free",
    summary:
      "Run agents on your Apple silicon Mac. No Cloud invitation required.",
    features: [
      "Local commands and Git worktrees",
      "Your own API keys or supported subscriptions",
      "Open source under the MIT license",
    ],
    action: (
      <>
        <DesktopDownload />
        <a
          href="/download/"
          className="inline-flex items-center gap-2 py-3 text-sm hover:underline desktop-cta:hidden"
        >
          Mac install guide <ArrowRight size={15} />
        </a>
      </>
    ),
  },
  {
    name: "Cloud",
    Icon: Cloud,
    price: "Invite only",
    summary:
      "Run agents on managed compute. Cloud pricing hasn’t been announced yet.",
    features: [
      "An isolated sandbox for each task",
      "Background runs while your Mac sleeps",
      "Approvals and code review in your browser",
    ],
    action: (
      <a
        className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 text-sm font-medium text-black hover:bg-zinc-200"
        href="/cloud/"
      >
        Explore Cloud <ArrowRight size={15} />
      </a>
    ),
  },
];

export default function PricingPage() {
  return (
    <>
      <Header />
      <main className="mx-auto max-w-[1100px] px-5 py-16 sm:px-8 sm:py-24">
        <h1 className="text-center text-5xl font-medium tracking-[-0.055em] sm:text-6xl">
          Pricing
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-center text-lg text-balance text-zinc-400">
          Start on your Mac for free. Choose Cloud when you want agents to keep
          working away from your desk.
        </p>
        <div className="mt-12 grid gap-5 md:grid-cols-2">
          {options.map(({ name, Icon, price, summary, features, action }) => (
            <section
              key={name}
              className="flex flex-col items-start rounded-2xl border border-white/15 bg-[#0c0c0e] p-6 last:bg-[radial-gradient(ellipse_at_top_right,#182a46,transparent_65%)] sm:p-9"
            >
              <h2 className="flex items-center gap-2 font-medium">
                <Icon size={19} /> LegionCode {name}
              </h2>
              <p className="mt-7 text-4xl font-medium tracking-[-0.045em]">
                {price}
              </p>
              <p className="mt-3 leading-relaxed text-zinc-400">{summary}</p>
              <ul className="my-8 w-full space-y-3 border-t border-white/15 pt-6 text-sm text-zinc-200">
                {features.map((item) => (
                  <li key={item} className="flex gap-2">
                    <Check
                      className="mt-0.5 shrink-0 text-blue-300"
                      size={16}
                    />
                    {item}
                  </li>
                ))}
              </ul>
              <div className="mt-auto">{action}</div>
            </section>
          ))}
        </div>
        <section className="mt-12 grid gap-4 border-t border-white/15 pt-9 md:grid-cols-[1fr_1.5fr]">
          <h2 className="text-2xl font-medium tracking-tight">
            Who pays for model usage?
          </h2>
          <div className="leading-relaxed text-zinc-400">
            <p>
              With your own key, your provider bills you directly. LegionCode
              adds no markup to tokens. If you sign in through a supported
              coding agent, your subscription’s usage limits apply. API calls
              may cost extra.
            </p>
            <a
              href="/docs/providers/"
              className="mt-5 inline-flex items-center gap-2 text-sm text-white hover:underline"
            >
              Check supported connections <ArrowRight size={15} />
            </a>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
