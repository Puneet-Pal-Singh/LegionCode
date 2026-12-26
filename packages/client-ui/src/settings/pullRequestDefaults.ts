import type { DevicePreferences } from "./devicePreferences.js";

/** Only seed editable fields. Never replace the contents of a draft. */
export function pullRequestDefaults(
  settings: Pick<DevicePreferences, "useCommitTitle" | "pullRequestTemplate">,
  message: string,
  host: "web" | "desktop",
) {
  const summary = message.trim().split(/\r?\n/, 1)[0]?.slice(0, 240) ?? "";
  const title = settings.useCommitTitle ? summary : "";
  const template = settings.pullRequestTemplate;
  const body = template === "summary" ? "## Summary\n- " + summary
    : template === "default" && host === "web" ? "## Summary\n-\n\n## Testing\n-"
    : "";
  return { title, body };
}
