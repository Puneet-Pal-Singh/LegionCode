import { basename } from "node:path";
import { digest, type Bucket, privateFolder, publishFile, type StorageHome } from "./storage-home";
import type { StorageRequest } from "../shared/storage";

type Save = Extract<StorageRequest, { action: "save" }>;

function output(input: Save): { area: Bucket; name: string; bytes: Buffer } {
  const { content, kind } = input;
  if (kind === "attachment" || kind === "visualization") {
    const media = /^data:(image\/(?:png|jpeg|webp|gif)|video\/(?:mp4|webm));base64,([a-zA-Z0-9+/]+=*)$/.exec(content);
    if (!media) throw new Error("Unsupported media");
    const bytes = Buffer.from(media[2]!, "base64");
    if (!bytes.length || bytes.toString("base64") !== media[2]) throw new Error("Invalid media");
    return { area: kind === "attachment" ? "attachments" : "visualizations", bytes,
      name: "Preview." + media[1]!.split("/")[1] };
  }
  if (kind === "session" || kind === "archived") {
    return { area: kind === "session" ? "sessions" : "archived_sessions", name: "Session.jsonl", bytes: Buffer.from(content) };
  }
  const safeName = basename(input.name).replace(/[^a-zA-Z0-9_.-]/g, "-").replace(/^[.-]+/, "").slice(0, 110) || "Output";
  // HTML stays inert on disk. Only the isolated in-app viewer renders it.
  const name = /\.(?:md|patch|diff|txt|json|csv)$/i.test(safeName) ? safeName : safeName + ".txt";
  const area = kind === "export" ? "exports" : kind === "snapshot" ? "turn-diff-snapshots"
    : /\.html?$/i.test(safeName) ? "visualizations" : "artifacts";
  return { area, name, bytes: Buffer.from(content) };
}

export async function storeOutput(home: StorageHome, input: Save) {
  const { area, name, bytes } = output(input);
  if (bytes.length > 16_000_000) throw new Error("Output exceeds storage limit");
  const folder = home.paths[area];
  const thread = await privateFolder(folder, digest(input.thread).slice(0, 24));
  const message = await privateFolder(thread, digest(input.message).slice(0, 24));
  const version = await privateFolder(message, digest(bytes).slice(0, 24));
  return publishFile(version, name, bytes, home.paths.tmp);
}
