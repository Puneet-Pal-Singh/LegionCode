import { followUpShortcuts } from "../conversation/conversation/composer-keyboard.js";
import { SettingsSwitch as Switch } from "./Switch.js";
import type { ComposerPreferences } from "../conversation/composerPreferences.js";
export type ComposerSettingsPreferences = ComposerPreferences;

export function ComposerSettingsSection({
  preferences,
  onChange,
}: {
  preferences: ComposerSettingsPreferences;
  onChange: (patch: Partial<ComposerSettingsPreferences>) => void;
}): React.ReactElement {
  const { alternate } = followUpShortcuts(preferences);
  const shortcut = alternate[0] === "⌘"
    ? alternate.map(key => key === "Shift" ? "⇧" : key === "Enter" ? "↩" : key).join("")
    : alternate.join("+");
  return (
    <section
      className="ui-surface-section px-5 py-4"
      aria-labelledby="composer-settings-heading"
    >
      <div className="mb-4">
        <h2
          id="composer-settings-heading"
          className="text-sm font-medium text-zinc-100"
        >
          Composer
        </h2>
        <p className="mt-1 text-sm text-zinc-400">
          Choose how messages look and how follow-up prompts are handled.
        </p>
      </div>

      <div className="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800/80 bg-zinc-950/45 px-4">
        <PreferenceSwitchRow
          label="Plain text composer"
          description="Keep Markdown and links literal while composing. Turn this off to show a formatted preview below the editor."
          checked={preferences.plainTextComposer}
          onCheckedChange={(checked) =>
            onChange({ plainTextComposer: checked })
          }
        />

        <PreferenceSwitchRow
          label="Show context usage"
          description="Show how close the current chat is to its context limit."
          checked={preferences.showContextWindowUsage}
          onCheckedChange={(checked) =>
            onChange({ showContextWindowUsage: checked })
          }
        />

        <div className="flex flex-col items-start gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <label
              htmlFor="composer-send-shortcut"
              className="block text-sm font-medium text-zinc-100"
            >
              Send message
            </label>
            <p className="mt-1 max-w-xl text-xs leading-5 text-zinc-500">
              Choose when Enter sends a prompt or inserts a new line.
            </p>
          </div>
          <select
            id="composer-send-shortcut"
            aria-label="Send message"
            value={preferences.sendShortcut}
            onChange={(event) =>
              onChange({
                sendShortcut: event.currentTarget.value as
                  | "enter"
                  | "modifier_enter",
              })
            }
            className="h-9 w-full rounded-lg border border-zinc-700/90 bg-zinc-900 px-3 text-sm text-zinc-100 shadow-sm outline-none transition-colors hover:border-zinc-600 focus-visible:border-zinc-500 focus-visible:ring-1 focus-visible:ring-zinc-400 sm:w-48 sm:shrink-0"
          >
            <option value="enter">Enter</option>
            <option value="modifier_enter">{alternate[0]} Enter</option>
          </select>
        </div>

        <div className="flex flex-col items-start gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
          <div className="min-w-0">
            <p className="text-sm font-medium text-zinc-100">
              Follow-up behavior
            </p>
            <p className="mt-1 max-w-xl text-xs leading-5 text-zinc-500">
              Queue follow-ups while LegionCode runs or steer the current run.
              Press {shortcut} to do the opposite for one message.
            </p>
          </div>
          <div
            role="group"
            aria-label="Follow-up behavior"
            className="flex self-end rounded-lg border border-zinc-700/90 bg-zinc-900 p-1 shadow-sm sm:shrink-0 sm:self-auto"
          >
            <FollowUpOption
              label="Queue"
              selected={preferences.followUpBehavior === "queue"}
              onClick={() => onChange({ followUpBehavior: "queue" })}
            />
            <FollowUpOption
              label="Steer"
              selected={preferences.followUpBehavior === "steer"}
              onClick={() => onChange({ followUpBehavior: "steer" })}
            />
          </div>
        </div>
      </div>
    </section>
  );
}

function PreferenceSwitchRow({
  label,
  description,
  checked,
  onCheckedChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}): React.ReactElement {
  return (
    <div className="flex flex-col items-start gap-3 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <p className="text-sm font-medium text-zinc-100">{label}</p>
        <p className="mt-1 max-w-xl text-xs leading-5 text-zinc-500">
          {description}
        </p>
      </div>
      <Switch
        label={label}
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="self-end sm:self-auto"
      />
    </div>
  );
}

function FollowUpOption({
  label,
  selected,
  onClick,
}: {
  label: "Queue" | "Steer";
  selected: boolean;
  onClick: () => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--lc-color-focus)] ${
        selected
          ? "bg-zinc-700 text-zinc-50 shadow-sm"
          : "text-zinc-400 hover:text-zinc-100"
      }`}
    >
      {label}
    </button>
  );
}
