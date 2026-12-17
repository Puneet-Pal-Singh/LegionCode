import type { AppAccount } from "@repo/shared-types";

export function profileName(user: AppAccount) {
  // A provider may use an email as the login. Keep it out of the sidebar.
  return [user.name?.trim(), user.login.trim()].find(value => value && !value.includes("@"));
}

export function AccountAvatar({ name }: { name: string }) {
  const initials = name.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase();
  return <span aria-hidden="true" className="lc-account-avatar">{initials}</span>;
}
