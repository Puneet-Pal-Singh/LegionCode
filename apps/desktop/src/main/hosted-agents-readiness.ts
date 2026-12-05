const WEB_CONSENT_MARKER = /<meta\s+name="legioncode-cloud-key-consent"\s+content="required"\s*\/?>/iu;

export async function supportsHostedAgents(
  location: { startUrl: string; brainCapabilitiesUrl: string },
  request: (url: string, options: RequestInit) => Promise<Response>,
): Promise<boolean> {
  const options = {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  } as const;
  const [web, brain] = await Promise.all([
    request(location.startUrl, options),
    request(location.brainCapabilitiesUrl, options),
  ]);
  if (!web.ok || !brain.ok) throw new Error("The hosted service could not be reached");
  const capabilities: unknown = await brain.json();
  return capabilities !== null && typeof capabilities === "object"
    && "requiresCloudProviderKeyStorageConsent" in capabilities
    && capabilities.requiresCloudProviderKeyStorageConsent === true
    && "supportsDesktopBrowserSignIn" in capabilities
    && capabilities.supportsDesktopBrowserSignIn === true
    && WEB_CONSENT_MARKER.test(await web.text());
}
