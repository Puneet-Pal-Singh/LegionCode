import type { R2Bucket } from "@cloudflare/workers-types";
import type { Env } from "../../types/ai";
import { withIdentitySessionRepository } from "../AuthService";
import { runtimeTurnArtifactKey } from "./EditArtifactObjectStore";

async function clearPrefix(bucket: R2Bucket, prefix: string) {
  // Each successful batch removes the first page, including on a later retry.
  for (;;) {
    const page = await bucket.list({ prefix, limit: 500 });
    if (page.objects.length) await bucket.delete(page.objects.map(object => object.key));
    if (!page.truncated) return;
  }
}

export async function cleanDeletedAccounts(env: Env, owner?: string) {
  const bucket = env.EDIT_ARTIFACTS;
  if (!bucket) return;
  await withIdentitySessionRepository(env, async repository => {
    if (!repository.pendingArtifactCleanup || !repository.finishArtifactCleanup) return;
    const jobs = await repository.pendingArtifactCleanup(owner);
    for (const job of jobs) {
      try {
        if (job.artifactId) {
          const key = runtimeTurnArtifactKey(job.artifactId);
          const object = await bucket.head(key);
          if (object && object.customMetadata?.userId !== job.owner) {
            throw new Error("Artifact ownership mismatch");
          }
          if (object) await bucket.delete(key);
        } else {
          for (const namespace of ["cloud-environments", "chat-media", "edit-artifacts", "resume-workspace-snapshots"]) {
            await clearPrefix(bucket, namespace + "/" + encodeURIComponent(job.owner) + "/");
          }
        }
        await repository.finishArtifactCleanup(job.owner, job.artifactId);
      } catch {
        console.warn("Account artifact removal incomplete. Retrying during scheduled cleanup.");
      }
    }
  });
}
