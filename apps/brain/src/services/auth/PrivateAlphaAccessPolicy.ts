import type { Env } from "../../types/ai";

const LOCALHOST_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export async function hasCloudAccess(
  request: Request,
  env: Env,
  checkInvitation: (logins: string[]) => Promise<boolean>,
): Promise<boolean> {
  const mode = env.PRIVATE_ALPHA_ACCESS_MODE?.trim().toLowerCase();
  if (mode === "open") return true;
  if (!mode && isLocalhostRequest(request.url)) return true;
  if (mode !== "allowlist") return false;
  const logins = (env.PRIVATE_ALPHA_GITHUB_LOGINS ?? "")
    .split(",").map((login) => login.trim().toLowerCase()).filter(Boolean);
  return logins.length > 0 && await checkInvitation(logins);
}

export function getPrivateAlphaWaitlistUrl(env: Env): string {
  return (
    env.PRIVATE_ALPHA_WAITLIST_URL ??
    "https://legioncode.dev/cloud/?access=pending"
  );
}

function isLocalhostRequest(requestUrl: string | undefined): boolean {
  if (!requestUrl) return false;

  try {
    return LOCALHOST_NAMES.has(new URL(requestUrl).hostname);
  } catch {
    return false;
  }
}
