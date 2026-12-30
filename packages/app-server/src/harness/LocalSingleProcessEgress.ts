import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { HarnessHostError } from "@repo/harness-core/server";

// A shared CDN address is not a provider identity. Require a single matching
// ClientHello server name before forwarding any bytes. TLS stays end to end.
function matchesHello(record: Buffer, host: string): boolean {
  if (
    record[0] !== 22 ||
    record[1] !== 3 ||
    record[5] !== 1 ||
    record.readUIntBE(6, 3) !== record.length - 9
  )
    return false;
  let offset = 43;
  const vector = (width: number) => {
    const size = record.readUIntBE(offset, width);
    offset += width + size;
    if (offset > record.length) throw new RangeError();
    return record.subarray(offset - size, offset);
  };
  vector(1); // session id
  vector(2); // cipher suites
  vector(1); // compression
  if (record.readUInt16BE(offset) !== record.length - offset - 2) return false;
  offset += 2;
  let matched = false;
  while (offset < record.length) {
    const type = record.readUInt16BE(offset);
    offset += 2;
    const data = vector(2);
    if (type !== 0) continue;
    if (
      matched ||
      data.readUInt16BE() !== data.length - 2 ||
      data[2] !== 0 ||
      data.readUInt16BE(3) !== host.length ||
      !data.subarray(5).equals(Buffer.from(host))
    )
      return false;
    matched = true;
  }
  return matched;
}

export async function openProviderEgress(
  harness: "codex" | "opencode" | "claude",
) {
  const hosts =
    harness === "claude"
      ? ["api.anthropic.com"]
      : harness === "opencode"
        ? ["api.openai.com", "opencode.ai"]
        : ["api.openai.com"];
  const password = randomBytes(32).toString("hex");
  const authorization =
    "Basic " + Buffer.from("local:" + password).toString("base64");
  const sockets = new Set<Duplex>();
  const track = (socket: Duplex) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const server = createServer({ maxHeaderSize: 4096 }, (request) =>
    request.destroy(),
  );
  server.maxConnections = 32;
  server.on("connection", (socket) => {
    track(socket);
    socket.setTimeout(10000, () => socket.destroy());
  });
  server.on("connect", (request, client, head) => {
    const host = hosts.find((candidate) => request.url === candidate + ":443");
    if (
      !host ||
      head.length ||
      request.headers["proxy-authorization"] !== authorization
    ) {
      client.destroy();
      return;
    }
    let hello = Buffer.alloc(0);
    const read = (chunk: Buffer) => {
      if (hello.length + chunk.length > 16389) return void client.destroy();
      hello = Buffer.concat([hello, chunk]);
      if (hello.length < 5 || hello.length < hello.readUInt16BE(3) + 5) return;
      try {
        if (
          hello.length !== hello.readUInt16BE(3) + 5 ||
          !matchesHello(hello, host)
        )
          return void client.destroy();
      } catch {
        return void client.destroy();
      }
      client.pause();
      client.off("data", read);
      const upstream = connect({ host, port: 443 });
      track(upstream);
      client.once("close", () => upstream.destroy());
      upstream.once("close", () => client.destroy());
      upstream.once("connect", () => {
        request.socket.setTimeout(0);
        upstream.write(hello);
        client.pipe(upstream).pipe(client);
      });
    };
    client.on("data", read);
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new HarnessHostError("invalid_launch");
  }
  let closing: Promise<boolean> | undefined;
  return {
    port: address.port,
    url: "http://local:" + password + "@127.0.0.1:" + address.port,
    close() {
      return (closing ??= new Promise<boolean>((resolve) => {
        server.close((error) => resolve(!error));
        for (const socket of sockets) socket.destroy();
      }));
    },
  };
}
