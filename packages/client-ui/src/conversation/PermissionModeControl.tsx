import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LockKeyhole,
  Check,
  ShieldCheck,
  ShieldOff,
  type LucideIcon,
} from "lucide-react";
import { PRODUCT_MODES, type ProductMode } from "@repo/shared-types";
import { cn } from "../classnames.js";
import { FullAccessConfirmation } from "./FullAccessConfirmation.js";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";

interface PermissionModeControlProps {
  value: ProductMode;
  availableModes?: readonly ProductMode[];
  environmentKind?: "hosted" | "local";
  onChange: (mode: ProductMode) => void;
  disabled?: boolean;
  appearance?: "pill" | "ghost";
  showIcon?: boolean;
  menuPlacement?: "above" | "below";
}

interface PermissionModeOption {
  value: ProductMode;
  label: string;
  description: string;
  Icon: LucideIcon;
}

// Both automatic IDs have the same native policy. Keep saved thread IDs and
// respect providers that offer only the older spelling.
function permissionOptions(
  value: ProductMode,
  available?: readonly ProductMode[],
): PermissionModeOption[] {
  const automatic =
    value === PRODUCT_MODES.AUTO_FOR_SAME_REPO ||
    (available &&
      !available.includes(PRODUCT_MODES.AUTO_FOR_SAFE) &&
      available.includes(PRODUCT_MODES.AUTO_FOR_SAME_REPO))
      ? PRODUCT_MODES.AUTO_FOR_SAME_REPO
      : PRODUCT_MODES.AUTO_FOR_SAFE;
  return [
    {
      value: PRODUCT_MODES.ASK_ALWAYS,
      label: "Ask for approval",
      description: "Ask before commands and edits outside your approvals.",
      Icon: LockKeyhole,
    },
    {
      value: automatic,
      label: "Approve for me",
      description: "Review small edits automatically. Ask before other changes and commands.",
      Icon: ShieldCheck,
    },
    {
      value: PRODUCT_MODES.FULL_AGENT,
      label: "Full access",
      description: "Allow edits and commands in the Cloud workspace.",
      Icon: ShieldOff,
    },
  ];
}

export function PermissionModeControl({
  value,
  availableModes,
  environmentKind = "hosted",
  onChange,
  disabled = false,
  appearance = "pill",
  showIcon = true,
  menuPlacement = "above",
}: PermissionModeControlProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isConfirmationOpen, setIsConfirmationOpen] = useState(false);
  const [modeAtConfirmationOpen, setModeAtConfirmationOpen] =
    useState<ProductMode | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const controlButtonRef = useRef<HTMLButtonElement>(null);
  const wasConfirmationVisibleRef = useRef(false);
  const options = permissionOptions(value, availableModes);
  const selectedOption = resolvePermissionModeOption(options, value);
  const SelectedIcon = selectedOption.Icon;
  const [details, setDetails] = useState(false);
  const description = (option: PermissionModeOption) =>
    option.value === PRODUCT_MODES.FULL_AGENT && environmentKind === "local"
      ? "Allow edits and commands with your Mac’s access."
      : option.description;
  const isMenuOpen = isOpen && !disabled;
  const isFullAccess = selectedOption.value === PRODUCT_MODES.FULL_AGENT;
  const fullAccessAvailable =
    !availableModes || availableModes.includes(PRODUCT_MODES.FULL_AGENT);
  const isConfirmationVisible =
    isConfirmationOpen && !disabled && fullAccessAvailable;
  const menuStyle = useViewportPopoverPosition(
    isMenuOpen,
    controlButtonRef,
    menuRef,
    {
      align: "auto",
      preferredWidth: 348,
      minWidth: 260,
      placement: menuPlacement,
      viewportPadding: 16,
    },
  );
  const closeMenu = useCallback(() => setIsOpen(false), []);
  const dismissRefs = useMemo(() => [menuRef], []);
  useOutsideDismiss(containerRef, isMenuOpen, closeMenu, {
    additionalRefs: dismissRefs,
    escapeFocusRef: controlButtonRef,
  });

  useEffect(() => {
    if (
      !isConfirmationVisible &&
      wasConfirmationVisibleRef.current &&
      !disabled
    ) {
      controlButtonRef.current?.focus();
    }
    wasConfirmationVisibleRef.current = isConfirmationVisible;
  }, [isConfirmationVisible, disabled]);

  useEffect(() => {
    if ((disabled || !fullAccessAvailable) && isConfirmationOpen) {
      setIsConfirmationOpen(false);
      setModeAtConfirmationOpen(null);
    }
  }, [disabled, fullAccessAvailable, isConfirmationOpen]);

  useEffect(() => {
    if (!isMenuOpen || menuStyle.visibility === "hidden") return;
    const menu = menuRef.current;
    const selected = menu?.querySelector<HTMLButtonElement>(
      'button[aria-checked="true"]:enabled',
    );
    (
      selected ??
      menu?.querySelector<HTMLButtonElement>(
        "button[role=menuitemradio]:enabled",
      )
    )?.focus({ preventScroll: true });
  }, [isMenuOpen, menuStyle.visibility]);

  const closeConfirmation = () => {
    setIsConfirmationOpen(false);
    setModeAtConfirmationOpen(null);
  };

  const confirmFullAccess = () => {
    if (
      disabled ||
      !fullAccessAvailable ||
      modeAtConfirmationOpen === null ||
      modeAtConfirmationOpen !== value
    ) {
      closeConfirmation();
      return;
    }
    closeConfirmation();
    onChange(PRODUCT_MODES.FULL_AGENT);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={controlButtonRef}
        type="button"
        onClick={() => {
          if (disabled) {
            return;
          }
          setDetails(false);
          setIsOpen((current) => !current);
        }}
        disabled={disabled}
        className={cn(
          appearance === "ghost"
            ? "inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-zinc-300 transition-all duration-200 hover:bg-zinc-800/50 hover:text-zinc-100"
            : "inline-flex items-center gap-1.5 rounded-full border border-zinc-700/70 bg-zinc-900/80 px-2.5 py-1 text-xs font-medium text-zinc-300 transition",
          appearance === "pill" &&
            "hover:border-zinc-500/70 hover:bg-zinc-800/70 hover:text-zinc-100",
          isFullAccess && "text-orange-400 hover:text-orange-300",
          disabled && "cursor-not-allowed opacity-45 hover:border-zinc-700/70",
        )}
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        aria-label="Permission mode"
        title={selectedOption.label}
        data-testid="permission-mode-control"
      >
        {showIcon ? (
          <SelectedIcon
            size={14}
            className={cn(isFullAccess ? "text-orange-400" : "text-zinc-400")}
          />
        ) : null}
        <span className="lc-composer-permission-label">
          {selectedOption.label}
        </span>
      </button>

      {isMenuOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              aria-orientation="vertical"
              aria-label="Permissions"
              onKeyDown={(event) => {
                if (
                  ![
                    "ArrowLeft",
                    "ArrowRight",
                    "ArrowUp",
                    "ArrowDown",
                    "Home",
                    "End",
                  ].includes(event.key)
                )
                  return;
                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    "button[role=menuitemradio]:enabled",
                  ),
                );
                if (!items.length) return;
                event.preventDefault();
                event.stopPropagation();
                const current = items.findIndex(
                  (item) => item === document.activeElement,
                );
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? items.length - 1
                      : (current +
                          (event.key === "ArrowUp" || event.key === "ArrowLeft"
                            ? -1
                            : 1) +
                          items.length) %
                        items.length;
                items[next]?.focus();
              }}
              onBlur={(event) => {
                if (
                  !event.currentTarget.contains(event.relatedTarget) &&
                  event.relatedTarget !== controlButtonRef.current
                )
                  closeMenu();
              }}
              className="lc-composer-permission-menu ui-surface-popover fixed z-50 overflow-y-auto p-1.5"
              style={menuStyle}
              data-testid="permission-mode-menu"
            >
              <div
                role="presentation"
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-zinc-400"
              >
                Permissions
                <button
                  type="button"
                  role="menuitem"
                  aria-expanded={details}
                  className="shrink-0 rounded text-zinc-400 hover:text-white focus-visible:ring-1 focus-visible:ring-zinc-500"
                  onClick={() => setDetails(!details)}
                >
                  {details ? "Show less" : "Learn more"}
                </button>
              </div>
              {details && (
                <p className="px-3 pb-2 text-xs leading-5 text-zinc-300">
                  Native checks the file path, size and replacement text.
                  Whole-file writes and sensitive edits need approval. Saved decisions cover
                  only the actions shown. Tool and network restrictions still apply.
                </p>
              )}
              <div role="presentation" className="mx-2 mb-1 border-t border-zinc-800" />
              <div role="presentation" className="space-y-0.5">
                {options.map((option) => {
                  const full = option.value === PRODUCT_MODES.FULL_AGENT;
                  const isSelected = option.value === selectedOption.value;
                  const available =
                    !availableModes || availableModes.includes(option.value);
                  return (
                    <button
                      key={option.value}
                      value={option.value}
                      type="button"
                      role="menuitemradio"
                      aria-label={option.label}
                      aria-description={description(option)}
                      aria-checked={isSelected}
                      tabIndex={isSelected ? 0 : -1}
                      onClick={() => {
                        if (disabled || !available) {
                          return;
                        }
                        setIsOpen(false);
                        if (isSelected) {
                          controlButtonRef.current?.focus();
                          return;
                        }
                        if (full) {
                          setModeAtConfirmationOpen(value);
                          setIsConfirmationOpen(true);
                          return;
                        }
                        onChange(option.value);
                        if (!controlButtonRef.current?.disabled) {
                          controlButtonRef.current?.focus();
                        }
                      }}
                      disabled={disabled || !available}
                      title={
                        available
                          ? undefined
                          : "Unavailable in this environment"
                      }
                      className={cn(
                        "ui-popover-item gap-3 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-zinc-600 disabled:cursor-not-allowed disabled:opacity-40",
                        isSelected && "bg-zinc-800/70",
                      )}
                    >
                      <option.Icon
                        size={16}
                        className={cn("shrink-0", full ? "text-orange-400" : "text-zinc-400")}
                        aria-hidden="true"
                      />
                      <span className="flex-1">
                        <span className={cn("block font-medium leading-5", full ? "text-orange-400" : "text-zinc-100")}>
                          {option.label}
                        </span>
                        <span
                          className="block text-xs leading-snug text-zinc-400"
                        >
                          {available
                            ? description(option)
                            : "Unavailable in this environment"}
                        </span>
                      </span>
                      {isSelected && <Check size={15} className="shrink-0 text-zinc-200" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>,
            document.body,
          )
        : null}

      {isConfirmationVisible ? (
        <FullAccessConfirmation
          environmentKind={environmentKind}
          onCancel={closeConfirmation}
          onConfirm={confirmFullAccess}
        />
      ) : null}
    </div>
  );
}

function resolvePermissionModeOption(
  options: PermissionModeOption[],
  value: ProductMode,
): PermissionModeOption {
  const option = options.find((entry) => entry.value === value);
  if (option) {
    return option;
  }

  throw new Error(
    `[permission-mode-control] Unsupported mode "${value}" received.`,
  );
}
