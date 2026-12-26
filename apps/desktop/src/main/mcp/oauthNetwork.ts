import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList } from "node:net";
import { oauthEndpoint } from "../../shared/mcp";

const reserved = new BlockList();
for (const [ip, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) reserved.addSubnet(ip, prefix);
reserved.addSubnet("2001::", 23, "ipv6");
reserved.addSubnet("2001:db8::", 32, "ipv6");
reserved.addSubnet("2002::", 16, "ipv6");

export async function publicAddress(url: URL, signal: AbortSignal) {
  if (!oauthEndpoint(url.href)) throw new Error("Invalid OAuth destination");
  signal.throwIfAborted();
  const records = await new Promise<Awaited<ReturnType<typeof resolveHost>>>((resolve, reject) => {
    function abort() { reject(signal.reason); }
    signal.addEventListener("abort", abort, { once: true });
    resolveHost(url.hostname).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
  if (!records.length || records.some(({ address, family }) => family === 4
    ? reserved.check(address) : !/^[23][a-f0-9]{3}:/.test(address) || reserved.check(address, "ipv6")))
    throw new Error("Non-public OAuth destination");
  return records[0]!.address;
}

function resolveHost(hostname: string) {
  return lookup(hostname, { all: true, order: "ipv4first" });
}

// The SDK sends strings or URLSearchParams. Pin the validated address for
// this request, retaining the original TLS identity and HTTP authority.
export function oauthFetch(origin: string, parent: AbortSignal) {
  return async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.origin !== origin || (init.body != null &&
        typeof init.body !== "string" && !(init.body instanceof URLSearchParams)))
      throw new Error("Unexpected OAuth request");
    const signal = init.signal ? AbortSignal.any([parent, init.signal]) : parent;
    const address = await publicAddress(url, signal);
    signal.throwIfAborted();
    const headers = new Headers(init.headers);
    headers.set("host", url.host);
    headers.set("accept-encoding", "identity");
    return new Promise<Response>((resolve, reject) => {
      const req = request(url, {
        hostname: address, servername: url.hostname, agent: false, signal,
        method: init.method, headers: Object.fromEntries(headers),
      }, res => {
        try {
          const status = res.statusCode ?? 500;
          if (status >= 300 && status < 400) {
            res.destroy();
            reject(new Error("OAuth redirects are not supported"));
            return;
          }
          const headers = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2)
            headers.append(res.rawHeaders[i]!, res.rawHeaders[i+1]!);
          if (status === 204 || status === 205) {
            res.resume();
            resolve(new Response(null, { status, headers }));
            return;
          }
          let bytes = 0;
          const chunks = res.iterator();
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              const chunk = await chunks.next();
              if (chunk.done) return controller.close();
              bytes += chunk.value.length;
              if (bytes > 1024 * 1024) {
                res.destroy();
                throw new Error("Oversized OAuth response");
              }
              controller.enqueue(chunk.value);
            },
            cancel() { res.destroy(); },
          });
          resolve(new Response(body, { status, headers }));
        } catch (error) {
          res.destroy();
          reject(error);
        }
      });
      req.on("error", reject);
      req.end(init.body?.toString());
    });
  };
}
