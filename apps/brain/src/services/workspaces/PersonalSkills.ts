import { AppServerOperationError } from "@legioncode/app-server/server";
import { parseSkillDocument, type PersonalSkillRequest, type PersonalSkillResult } from "@repo/platform-protocol/skills";
import type { Env } from "../../types/ai";

function conflict() {
  return new AppServerOperationError(409, "conflict", "Skill changed. Reload before saving.");
}

export async function personalSkills(env: Env, owner: string, request: PersonalSkillRequest): Promise<PersonalSkillResult> {
  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket) throw new AppServerOperationError(503, "server_unavailable", "Skills unavailable");
  const prefix = "personal-skills/" + encodeURIComponent(owner) + "/";
  function entries(object: Pick<R2Object, "key" | "customMetadata">) {
    const { revision, summary } = object.customMetadata ?? {};
    return revision && summary ? [{ name: object.key.slice(prefix.length), revision, description: decodeURIComponent(summary) }] : [];
  }
  if (request.action === "list") {
    const options: R2ListOptions & { include: "customMetadata"[] } = {
      prefix, limit: 100, include: ["customMetadata"],
      ...(request.after ? { startAfter: prefix + request.after } : {}),
    };
    const page = await bucket.list(options);
    return { entries: page.objects.flatMap(entries), after: page.truncated ? page.objects.at(-1)!.key.slice(prefix.length) : undefined };
  }
  const key = prefix + request.name;
  if (request.action === "read") {
    const object = await bucket.get(key);
    if (!object || !entries(object).length) return { entries: [] };
    return { entries: entries(object), text: (await object.json<{ text: string }>()).text };
  }
  const current = await bucket.head(key);
  if ((current?.customMetadata?.revision ?? null) !== request.revision) throw conflict();
  // A conditional tombstone avoids deleting a concurrent replacement. Include
  // the revision in the payload so identical edits also change the ETag.
  const revision = crypto.randomUUID();
  const customMetadata: Record<string, string> = {};
  if (request.action === "save") {
    try {
      const skill = parseSkillDocument(request.text);
      if (skill.name !== request.name) throw new Error();
      customMetadata.revision = revision;
      customMetadata.summary = encodeURIComponent([...skill.description].slice(0, 150).join(""));
    } catch {
      throw new AppServerOperationError(400, "invalid_request", "Invalid SKILL.md or mismatched name.");
    }
  }
  const saved = await bucket.put(key, JSON.stringify({ revision, text: request.action === "save" ? request.text : undefined }), {
    onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" }, customMetadata,
  });
  if (!saved) throw conflict();
  return { entries: entries(saved) };
}
