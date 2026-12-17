import { z } from "zod";
import { ArtifactIdSchema, TurnIdSchema } from "./ids.js";
import { GitObjectIdSchema } from "./task-workspaces.js";
import { ProtocolTimestampSchema } from "./common.js";

const SavedPathSchema = z
  .string()
  .min(1)
  .max(2_048)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !/^[A-Za-z]:/u.test(path) &&
      !path.includes("\\") &&
      !Array.from(path).some((character) => {
        const code = character.charCodeAt(0);
        return code <= 31 || code === 127;
      }) &&
      !path
        .split("/")
        .some(
          (segment) =>
            !segment ||
            segment === "." ||
            segment === ".." ||
            segment.toLowerCase() === ".git",
        ),
    "Saved selection must contain repository-relative file paths",
  );

export const TurnArtifactCommitSelectionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }).strict(),
  z
    .object({
      kind: z.literal("paths"),
      paths: z
        .array(SavedPathSchema)
        .min(1)
        .max(2_000)
        .refine(
          (paths) => new Set(paths).size === paths.length,
          "Saved selection cannot contain duplicate paths",
        ),
    })
    .strict(),
]);
export type TurnArtifactCommitSelection = z.infer<
  typeof TurnArtifactCommitSelectionSchema
>;

/** Selects the one published immutable diff of an authorized settled Turn.
 * Requested paths select saved file entries, never current filesystem content.
 * Workspace, attempt, artifact identity and rename path pairs are server-derived. */
export const CommitTurnArtifactRequestSchema = z
  .object({
    turnId: TurnIdSchema,
    selection: TurnArtifactCommitSelectionSchema,
    includeCleanupStatus: z.boolean().optional(),
    message: z
      .string()
      .trim()
      .min(1)
      .max(10_000)
      .regex(/^[^\0\r\n]+$/u),
    author: z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .regex(/^[^\0\r\n]+$/u),
        email: z.string().email().max(320),
      })
      .strict()
      .optional(),
  })
  .strict();
export type CommitTurnArtifactRequest = z.infer<
  typeof CommitTurnArtifactRequestSchema
>;

/** The actual committed source and Git receipt, never a fabricated success. */
export const CommitTurnArtifactResponseSchema = z
  .object({
    turnId: TurnIdSchema,
    artifactId: ArtifactIdSchema,
    commitSha: GitObjectIdSchema,
    cleanupStatus: z.enum(["closed", "retained"]).optional(),
    branchName: z
      .string()
      .min(1)
      .max(1_024)
      .regex(/^[^\0\r\n]+$/u),
  })
  .strict();
export type CommitTurnArtifactResponse = z.infer<
  typeof CommitTurnArtifactResponseSchema
>;

/** Reads only the original outcome of one saved review in the current local grant. */
export const ReadTurnArtifactCommitRequestSchema = z.object({
  turnId: TurnIdSchema,
  grantedAt: ProtocolTimestampSchema,
}).strict();
export type ReadTurnArtifactCommitRequest = z.infer<typeof ReadTurnArtifactCommitRequestSchema>;

export const ReadTurnArtifactCommitResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unrecorded") }).strict(),
  z.object({ status: z.literal("unconfirmed") }).strict(),
  z.object({
    status: z.literal("recorded"),
    receipt: CommitTurnArtifactResponseSchema.required({ cleanupStatus: true }),
    canPublish: z.boolean(),
  }).strict(),
]).refine((result) => result.status !== "recorded" || !result.canPublish || result.receipt.cleanupStatus === "closed");
export type ReadTurnArtifactCommitResponse = z.infer<typeof ReadTurnArtifactCommitResponseSchema>;
