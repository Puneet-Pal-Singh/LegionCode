import { useEffect, useId, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { DesktopBuildInfo } from "../../shared/desktop-api";
import { DesktopProviderSetup } from "./DesktopProviderSetup";

const sectionLabels = {
  providers: "Providers",
  about: "About",
};

const sections = ["providers", "about"] as const;
type SettingsSection = (typeof sections)[number];

interface Props {
  open: boolean;
  onClose: () => void;
  client: AppServerClient | null;
  ready: boolean;
  build: DesktopBuildInfo;
  preferApiProvider: boolean;
}

export function DesktopSettingsDialog({ open, onClose, client, ready, build, preferApiProvider }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [activeSection, setActiveSection] = useState<SettingsSection>("providers");

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  const content = {
    providers: (
      <DesktopProviderSetup
        client={client}
        ready={ready}
        codexArch={build.platform === "darwin" ? build.arch : undefined}
        preferApiProvider={preferApiProvider}
      />
    ),
    about: (
      <dl className="desktop-about">
        <div><dt>Version</dt><dd>{build.version}</dd></div>
        <div><dt>Platform</dt><dd>{build.platform} · {build.arch}</dd></div>
      </dl>
    ),
  };

  return (
    <dialog
      ref={dialog}
      className="desktop-settings-dialog"
      aria-labelledby={`${id}-title`}
      onClose={() => {
        setActiveSection("providers");
        onClose();
      }}
    >
      <div className="desktop-settings-sidebar">
        <h2 id={`${id}-title`}>Settings</h2>
        <nav aria-label="Settings sections">
          {sections.map((section) => (
            <button
              key={section}
              id={`${id}-nav-${section}`}
              type="button"
              aria-current={section === activeSection ? "page" : undefined}
              aria-controls={`${id}-panel-${section}`}
              onClick={() => setActiveSection(section)}
            >
              {sectionLabels[section]}
            </button>
          ))}
        </nav>
      </div>
      <div className="desktop-settings-main">
        <header className="desktop-settings-header">
          <h3>{activeSection === "about" ? "About LegionCode Desktop" : sectionLabels[activeSection]}</h3>
          <button type="button" autoFocus onClick={() => dialog.current?.close()}>Close settings</button>
        </header>
        {sections.map((section) => (
          <section
            key={section}
            id={`${id}-panel-${section}`}
            className="desktop-settings-body"
            aria-labelledby={`${id}-nav-${section}`}
            hidden={section !== activeSection}
          >
            {open ? content[section] : null}
          </section>
        ))}
      </div>
    </dialog>
  );
}
