import { WorkerEntrypoint } from "cloudflare:workers";
import { packageHosts, type RuntimeAccess } from "@repo/worker-protocol/private/cloud-filesystem";

type Policy = Pick<RuntimeAccess["policy"], "packages" | "domains" | "unrestricted" | "secrets">;
export type Outbound = { policy: Policy; values: RuntimeAccess["values"] };

// The sandbox supplies Host, headers and body. Credentials never enter its filesystem.
// Revalidate the destination URL and never forward an injected header on a redirect.
export class EnvironmentOutbound extends WorkerEntrypoint<unknown, Outbound> {
  async fetch(request: Request): Promise<Response> {
    const { policy, values } = this.ctx.props;
    const url = new URL(request.url);
    const allowed = policy.unrestricted || policy.domains.includes(url.hostname) ||
      (policy.packages && packageHosts.includes(url.hostname));
    if (!allowed || url.port || url.username || url.password || !["http:", "https:"].includes(url.protocol) ||
        request.headers.has("upgrade") || request.method === "CONNECT") return new Response(null, { status: 403 });
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete("proxy-authorization");
    const auth = headers.get("authorization") ?? "";
    const marker = /^(Bearer )?\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}$/i.exec(auth);
    if (marker) {
      const target = policy.secrets.find(secret => secret.key === marker[2] && secret.domains.includes(url.hostname));
      const entry = target && values.find(secret => secret.key === target.key);
      if (!entry || url.protocol !== "https:") return new Response(null, { status: 403 });
      headers.set("authorization", (marker[1] ?? "") + entry.value);
    }
    return fetch(url.href, { method: request.method, headers, body: request.body, redirect: "manual" });
  }
}
