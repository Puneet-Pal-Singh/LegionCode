// Check the explicit search root and individual reads before permission grants.
// The workspace scope and descriptor backends still validate resolved paths.
export function isPrivatePlanPath(path: unknown): boolean {
  if (typeof path !== "string") return false;
  return path.split(/[\\/]/).some(part =>
    /^(?:\.git|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.dev\.vars(?:\..*)?|\.env(?:\..*)?|id_(?:rsa|ed25519|ecdsa)|.*\.(?:pem|key|p12|pfx))$/i.test(part),
  );
}
