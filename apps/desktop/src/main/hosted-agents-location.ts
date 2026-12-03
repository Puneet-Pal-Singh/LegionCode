const GITHUB_ORIGIN = "https://github.com";
const PRODUCT_ORIGIN = "https://legioncode.dev";
const GITHUB_AUTH_PATH = /^\/(?:login|session|sessions)(?:\/|$)/u;
const BRAIN_AUTH_PATH = /^\/auth\/github\/(?:login|reauthorize|callback)\/?$/u;

export function getHostedAgentsLocation(localPreview: boolean) {
  const webOrigin = localPreview ? "http://localhost:5174" : PRODUCT_ORIGIN;
  const brainOrigin = localPreview ? "http://localhost:8788" : "https://brain.legioncode.dev";
  return {
    startUrl: `${webOrigin}/agents/`,
    brainCapabilitiesUrl: `${brainOrigin}/api/debug/runtime`,
    sessionDirectory: localPreview ? "hosted-preview-session" : "hosted-session",
    title: localPreview ? "LegionCode Cloud Preview" : "LegionCode Cloud",
    allowsNavigation(rawUrl: string): boolean {
      const url = parseNavigationUrl(rawUrl);
      if (!url) return false;
      if (url.origin === GITHUB_ORIGIN) return GITHUB_AUTH_PATH.test(url.pathname);
      if (url.origin === brainOrigin) return BRAIN_AUTH_PATH.test(url.pathname);
      if (url.origin === PRODUCT_ORIGIN && /^\/cloud\/?$/u.test(url.pathname)) return true;
      if (url.origin !== webOrigin) return false;
      return /^\/agents(?:\/|$)/u.test(url.pathname)
        || (localPreview && (url.pathname === "/" ||
          BRAIN_AUTH_PATH.test(url.pathname.replace(/^\/__legioncode\/brain/u, ""))));
    },
  };
}

export function hostedAgentExternalLink(rawUrl: string): string | undefined {
  const url = parseNavigationUrl(rawUrl);
  if (url?.origin === GITHUB_ORIGIN && /^\/[^/]+\/[^/]+\/(?:pull|issues)\/\d+\/?$/u.test(url.pathname)) return url.href;
  if (url?.origin === PRODUCT_ORIGIN && /^\/(?:docs|cloud)(?:\/|$)/u.test(url.pathname)) return url.href;
  if (url?.origin === PRODUCT_ORIGIN && /^\/(?:terms|privacy)\/?$/u.test(url.pathname)) return url.href;
  return undefined;
}

function parseNavigationUrl(rawUrl: string): URL | undefined {
  try {
    const url = new URL(rawUrl);
    return !["https:", "http:"].includes(url.protocol) || url.username || url.password
      ? undefined : url;
  } catch {
    return undefined;
  }
}
