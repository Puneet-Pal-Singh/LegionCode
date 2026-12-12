import {
  discoverAuthorizationServerMetadata, discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { BrowserWindow, dialog, shell } from "electron";
import { z } from "zod";
import { oauthEndpoint, oauthOptions } from "../../shared/mcp";
import { withCallback } from "./oauthCallback";
import { oauthFetch, publicAddress } from "./oauthNetwork";

const endpoint = z.string().max(4096).refine(oauthEndpoint);
const clientId = oauthOptions.shape.clientId.unwrap();

// Main process only. Store just enough information to refresh at the same
// issuer and token endpoint, even if discovery changes between sessions.
export const grant = z.object({
  issuer: endpoint, authorizationEndpoint: endpoint, tokenEndpoint: endpoint, resource: endpoint,
  clientId, access: z.string().regex(/^[A-Za-z0-9._~+/-]+=*$/).max(32768),
  refresh: z.string().min(1).max(32768).optional(),
  expires: z.number().finite().optional(),
});
export type Grant = z.infer<typeof grant>;

function credentials(tokens: OAuthTokens) {
  if (tokens.token_type.toLowerCase() !== "bearer") throw new Error("Expected Bearer");
  return {
    access: tokens.access_token, refresh: tokens.refresh_token,
    expires: tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000,
  };
}

function checkEndpoint(raw: string, issuer: URL) {
  const url = new URL(endpoint.parse(raw));
  if (url.origin !== issuer.origin) throw new Error("Unexpected authorization endpoint");
  return url;
}

async function confirmBrowser(server: URL, destination: URL, scope: string | undefined, signal: AbortSignal) {
  const window = BrowserWindow.getFocusedWindow();
  signal.throwIfAborted();
  if (!window) throw new Error("Sign in from Desktop");
  const result = await dialog.showMessageBox(window, {
    type: "question", buttons: ["Cancel", "Open browser"], defaultId: 0, cancelId: 0, signal,
    message: "Sign in to " + server.origin + "?",
    detail: "Continue only if you trust this sign-in destination.\n" + destination.href +
      "\nRequested access: " + (scope || "Server default"),
  });
  signal.throwIfAborted();
  if (result.response !== 1) throw new Error("Cancelled");
}

export async function signIn(raw: string, options: z.infer<typeof oauthOptions>, parent: AbortSignal) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(180000)]);
  const server = new URL(endpoint.parse(raw));
  const info = await discoverOAuthProtectedResourceMetadata(server, {},
    oauthFetch(server.origin, AbortSignal.any([signal, AbortSignal.timeout(12000)])));
  const resource = new URL(endpoint.parse(info.resource));
  if (resource.origin !== server.origin ||
      !(server.pathname + "/").startsWith(resource.pathname.replace(/\/$/, "") + "/"))
    throw new Error("Wrong OAuth resource");
  const issuer = new URL(endpoint.parse(info.authorization_servers?.[0]));
  const fetchFn = oauthFetch(issuer.origin, signal);
  const metadata = await discoverAuthorizationServerMetadata(issuer, {
    fetchFn: oauthFetch(issuer.origin, AbortSignal.any([signal, AbortSignal.timeout(12000)])),
  });
  if (!metadata || new URL(metadata.issuer).href !== issuer.href ||
      !metadata.code_challenge_methods_supported?.includes("S256"))
    throw new Error("Incompatible OAuth issuer");
  const destination = checkEndpoint(metadata.authorization_endpoint, issuer);
  checkEndpoint(metadata.token_endpoint, issuer);
  if (!options.clientId) checkEndpoint(metadata.registration_endpoint ?? "", issuer);
  await confirmBrowser(server, destination, options.scope, signal);
  const { code, redirectUrl, proof } = await withCallback(metadata.issuer, signal, async (redirectUrl, state) => {
    const client = options.clientId ? { client_id: options.clientId } : await registerClient(issuer, {
      metadata, fetchFn, scope: options.scope,
      clientMetadata: {
        redirect_uris: [redirectUrl], grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"], token_endpoint_auth_method: "none", client_name: "LegionCode Desktop",
      },
    });
    const clientInformation = { client_id: clientId.parse(client.client_id) };
    const { authorizationUrl, codeVerifier } = await startAuthorization(issuer, {
      metadata, clientInformation, redirectUrl, scope: options.scope, state, resource: info.resource,
    });
    if (authorizationUrl.origin !== destination.origin || authorizationUrl.pathname !== destination.pathname ||
        authorizationUrl.searchParams.get("code_challenge_method") !== "S256")
      throw new Error("Unexpected sign-in URL");
    await publicAddress(destination, signal);
    signal.throwIfAborted();
    await shell.openExternal(authorizationUrl.href);
    return { clientInformation, codeVerifier };
  });
  const tokens = await exchangeAuthorization(issuer, {
    ...proof, metadata, fetchFn, authorizationCode: code, redirectUri: redirectUrl, resource: info.resource,
  });
  signal.throwIfAborted();
  return grant.parse({ issuer: metadata.issuer, authorizationEndpoint: destination.href, tokenEndpoint: metadata.token_endpoint,
    resource: info.resource, clientId: proof.clientInformation.client_id, ...credentials(tokens) });
}

export async function refresh(current: Grant, signal: AbortSignal): Promise<Grant> {
  if (!current.refresh) throw new Error("Sign in again");
  const issuer = new URL(current.issuer);
  checkEndpoint(current.tokenEndpoint, issuer);
  const tokens = await refreshAuthorization(issuer, {
    metadata: {
      issuer: current.issuer, token_endpoint: current.tokenEndpoint,
      authorization_endpoint: current.authorizationEndpoint, response_types_supported: ["code"],
      token_endpoint_auth_methods_supported: ["none"],
    },
    clientInformation: { client_id: current.clientId }, resource: current.resource,
    refreshToken: current.refresh, fetchFn: oauthFetch(issuer.origin, signal),
  });
  signal.throwIfAborted();
  const next = credentials(tokens);
  // A provider can renew access without rotating its refresh token.
  return grant.parse({ ...current, ...next, refresh: next.refresh ?? current.refresh });
}
