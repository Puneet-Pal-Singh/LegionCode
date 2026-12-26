import { Buffer } from "node:buffer";
import { DesktopGitHubPublicationDestinationSchema } from "./GitHubInstallationCredentials";

const advertisementType = "application/x-git-receive-pack-advertisement";
const requestType = "application/x-git-receive-pack-request";
const resultType = "application/x-git-receive-pack-result";
const zeroOid = "0".repeat(40);
const sha1 = /^[a-f0-9]{40}(?![\s\S])/u;
const maxAdvertisementBytes = 2 * 1024 * 1024;
const maxResultBytes = 64 * 1024;
const maxPackBytes = 8 * 1024 * 1024;
const maxPacketBytes = 65_520;
const timeoutMs = 45_000;

export class ReviewedGitPackPushError extends Error {
  constructor(readonly code: "invalid_input" | "unavailable" | "base_changed" | "ref_exists" | "unconfirmed") {
    super("Reviewed Git pack push failed: " + code);
    this.name = "ReviewedGitPackPushError";
  }
}

type ReviewedGitPackPush = Readonly<{
  target: { readonly owner: string; readonly name: string };
  base: { readonly branch: string; readonly sha: string };
  token: string;
  commitSha: string;
  headBranch: string;
  pack: Uint8Array;
  signal: AbortSignal;
  beforeDispatch: () => void | Promise<void>;
}>;

/** The caller owns repository authorization, the pack receipt and durable
 * dispatch. A successful report still requires exact remote ref readback. */
export async function pushReviewedGitPack(input: ReviewedGitPackPush): Promise<void> {
  const { base: { branch: baseBranch, sha: baseSha }, commitSha, headBranch, token, beforeDispatch } = input;
  const target = DesktopGitHubPublicationDestinationSchema.safeParse({
    owner: input.target.owner, name: input.target.name,
  });
  if (!target.success || !sha1.test(commitSha) || commitSha === zeroOid ||
      !sha1.test(baseSha) || baseSha === zeroOid || !validBaseBranch(baseBranch) ||
      !/^legioncode\/[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/u.test(headBranch) || headBranch === baseBranch ||
      token.length > 4096 || !/^ghs_[A-Za-z0-9_.-]{36,}(?![\s\S])/u.test(token) ||
      !(input.pack instanceof Uint8Array) || input.pack.byteLength < 33 ||
      input.pack.byteLength > maxPackBytes) throw new ReviewedGitPackPushError("invalid_input");

  const pack = Uint8Array.from(input.pack);
  const header = new DataView(pack.buffer);
  const version = header.getUint32(4);
  if (header.getUint32(0) !== 0x5041434b || (version !== 2 && version !== 3) || header.getUint32(8) === 0)
    throw new ReviewedGitPackPushError("invalid_input");

  const { owner, name } = target.data;
  const repo = "https://github.com/" + encodeURIComponent(owner) + "/" + encodeURIComponent(name) + ".git";
  const headRef = "refs/heads/" + headBranch;
  const baseRef = Buffer.from("refs/heads/" + baseBranch).toString("latin1");
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]);
  const authorization = "Basic " + Buffer.from("x-access-token:" + token).toString("base64");
  let objectFormatAdvertised: boolean;
  try {
    const advertisement = await fetch(repo + "/info/refs?service=git-receive-pack", {
      method: "GET", redirect: "manual", cache: "no-store", signal,
      headers: { Authorization: authorization, Accept: advertisementType },
    });
    objectFormatAdvertised = readReceiveAdvertisement(
      await readPacketResponse(advertisement, advertisementType, maxAdvertisementBytes), headRef, baseRef, baseSha,
    );
  } catch (error) {
    if (error instanceof ReviewedGitPackPushError) throw error;
    throw new ReviewedGitPackPushError("unavailable");
  }

  // Git compare-creates this ref atomically when the command's old SHA is zero.
  const capabilities = objectFormatAdvertised ? " report-status object-format=sha1" : " report-status";
  const command = Buffer.from(zeroOid + " " + commitSha + " " + headRef + "\0" + capabilities);
  const body = Buffer.concat([Buffer.from((command.length + 4).toString(16).padStart(4, "0")), command, Buffer.from("0000"), pack]);
  if (signal.aborted) throw new ReviewedGitPackPushError("unavailable");
  await beforeDispatch();
  if (signal.aborted) throw new ReviewedGitPackPushError("unavailable");
  try {
    const result = await fetch(repo + "/git-receive-pack", {
      method: "POST", redirect: "manual", cache: "no-store", signal, body,
      headers: { Authorization: authorization, "Content-Type": requestType, Accept: resultType },
    });
    const packets = packetLines(await readPacketResponse(result, resultType, maxResultBytes));
    if (packets.next().value !== "unpack ok" || packets.next().value !== "ok " + headRef ||
        packets.next().value !== null || !packets.next().done || signal.aborted)
      throw new ReviewedGitPackPushError("unconfirmed");
  } catch {
    throw new ReviewedGitPackPushError("unconfirmed");
  }
}

function validBaseBranch(branch: string): boolean {
  const encoded = Buffer.from(branch);
  return encoded.length <= 255 && encoded.toString() === branch && branch !== "HEAD" && branch !== "@" &&
    !branch.startsWith("-") && !branch.endsWith(".") && !branch.includes("..") && !branch.includes("@{") &&
    !/[\x00-\x20\x7f~^:?*\[\\]/u.test(branch) &&
    branch.split("/").every((component) => component && !component.startsWith(".") && !component.endsWith(".lock"));
}

function readReceiveAdvertisement(bytes: Uint8Array, headRef: string, baseRef: string, baseSha: string): boolean {
  const packets = packetLines(bytes);
  if (packets.next().value !== "# service=git-receive-pack" || packets.next().value !== null)
    throw new ReviewedGitPackPushError("unavailable");

  const first = packets.next().value;
  if (typeof first !== "string") throw new ReviewedGitPackPushError("unavailable");
  const separator = first.indexOf("\0");
  if (separator < 0) throw new ReviewedGitPackPushError("unavailable");
  const capabilities = first.slice(separator + 1).trim().split(/ +/u);
  if (capabilities.some((value) => !/^[!-~]+$/u.test(value)) || !capabilities.includes("report-status"))
    throw new ReviewedGitPackPushError("unavailable");
  const formats = capabilities.filter((value) => value === "object-format" || value.startsWith("object-format="));
  if (formats.length > 1 || (formats.length === 1 && formats[0] !== "object-format=sha1"))
    throw new ReviewedGitPackPushError("unavailable");

  const firstRef = first.slice(0, separator);
  const emptyRepository = firstRef === zeroOid + " capabilities^{}";
  let baseSeen = !emptyRepository && observeAdvertisedRef(firstRef, headRef, baseRef, baseSha);
  let shallowSeen = false;
  for (const line of packets) {
    if (line === null) {
      if (!packets.next().done) throw new ReviewedGitPackPushError("unavailable");
      if (!baseSeen) throw new ReviewedGitPackPushError("base_changed");
      return formats.length === 1;
    }
    if (line.startsWith("shallow ") && sha1.test(line.slice(8)) && line.slice(8) !== zeroOid) {
      shallowSeen = true;
      continue;
    }
    if (emptyRepository || shallowSeen) throw new ReviewedGitPackPushError("unavailable");
    if (observeAdvertisedRef(line, headRef, baseRef, baseSha)) {
      if (baseSeen) throw new ReviewedGitPackPushError("unavailable");
      baseSeen = true;
    }
  }
  throw new ReviewedGitPackPushError("unavailable");
}

function observeAdvertisedRef(line: string, headRef: string, baseRef: string, baseSha: string): boolean {
  const oid = line.slice(0, 40);
  const ref = line.slice(41);
  if (!sha1.test(oid) || oid === zeroOid || line[40] !== " " ||
      !(ref === "HEAD" || ref === ".have" || ref.startsWith("refs/")) ||
      /[\x00-\x20\x7f]/u.test(ref)) throw new ReviewedGitPackPushError("unavailable");
  if (ref === headRef || ref.startsWith(headRef + "/") || headRef.startsWith(ref + "/"))
    throw new ReviewedGitPackPushError("ref_exists");
  if (ref !== baseRef) return false;
  if (oid !== baseSha) throw new ReviewedGitPackPushError("base_changed");
  return true;
}

function* packetLines(bytes: Uint8Array): Generator<string | null, void> {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset < data.length) {
    const frame = data.toString("latin1", offset, offset + 4);
    if (!/^[0-9a-f]{4}(?![\s\S])/u.test(frame)) throw new ReviewedGitPackPushError("unavailable");
    const length = Number.parseInt(frame, 16);
    if (length === 0) {
      offset += 4;
      yield null;
      continue;
    }
    if (length < 5 || length > maxPacketBytes || offset + length > data.length)
      throw new ReviewedGitPackPushError("unavailable");
    const end = offset + length;
    const line = data.toString("latin1", offset + 4, data[end - 1] === 10 ? end - 1 : end);
    offset = end;
    yield line;
  }
}

async function readPacketResponse(response: Response, expectedType: string, limit: number): Promise<Uint8Array> {
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  const body = response.body;
  if (response.status !== 200 || response.redirected || type !== expectedType || !body) {
    await body?.cancel().catch(() => undefined);
    throw new ReviewedGitPackPushError("unavailable");
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        complete = true;
        return Buffer.concat(chunks, size);
      }
      size += value.byteLength;
      if (size > limit) throw new ReviewedGitPackPushError("unavailable");
      if (value.byteLength) chunks.push(value);
    }
  } finally {
    if (!complete) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
