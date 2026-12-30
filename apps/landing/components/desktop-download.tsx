import { Download } from "lucide-react";
import { FaApple } from "react-icons/fa6";
import { desktopInstaller, desktopRelease } from "@/lib/desktop-release";

const styles = {
  primary: "hidden h-11 px-5 desktop-cta:inline-flex",
  compact: "inline-flex min-h-9 px-4",
  navigation: "hidden hover:text-white lg:desktop-cta:inline-flex",
};

export default function DesktopDownload({
  variant = "primary",
}: {
  variant?: keyof typeof styles;
}) {
  const navigation = variant === "navigation";
  return (
    <a
      href={desktopInstaller}
      download={desktopRelease.file}
      title={`Apple silicon · Unsigned preview for first installs · ${desktopRelease.size}`}
      className={`items-center justify-center gap-2 ${styles[variant]} ${navigation ? "" : "rounded-full bg-white font-medium text-black transition-colors hover:bg-zinc-200"}`}
    >
      {navigation ? (
        <>
          Download<span className="sr-only"> for macOS</span>
          <Download aria-hidden size={15} />
        </>
      ) : (
        <>
          <FaApple aria-hidden size={variant === "compact" ? 15 : 17} />
          Download for macOS
        </>
      )}
    </a>
  );
}
