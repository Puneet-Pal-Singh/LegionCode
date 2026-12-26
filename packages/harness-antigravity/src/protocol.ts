import { z } from "zod";

export const antigravityRelease = Object.freeze({
  version: "1.5.29",
  platform: "linux-x64",
  archiveUrl:
    "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/linux-x64/cli_linux_x64.tar.gz",
  executableBytes: 338_625_512,
  archiveSha512:
    "c1a8daa2fba8a7e03d2281c524bf48ff8f76d83d8f91b8dda24d9638b913eed3c98a83bc7b2d3e46ca285ce908bc363ac0d04332a37b53ffa24bab989f892c26",
});

const authRoutes = ["gemini-api-key", "oauth-personal"] as const;
export type AntigravityAuthRoute = (typeof authRoutes)[number];

const initializeResult = z.object({
  protocolVersion: z.literal(1),
  authMethods: z.array(z.object({ id: z.string() })).max(32),
});

export function advertisedAntigravityRoutes(
  result: unknown,
): readonly AntigravityAuthRoute[] {
  const initialized = initializeResult.safeParse(result);
  if (!initialized.success)
    throw new Error("Antigravity ACP initialization was rejected");
  return Object.freeze(
    authRoutes.filter((route) =>
      initialized.data.authMethods.some((method) => method.id === route),
    ),
  );
}

export const initializeRequest = Object.freeze({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: "legioncode", title: "LegionCode", version: "1.0.0" },
  },
});
