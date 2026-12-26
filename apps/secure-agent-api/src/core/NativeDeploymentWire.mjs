export const NATIVE_DEPLOYMENT_MAX_LIFETIME_MS = 24 * 60 * 60 * 1_000;

const noCapabilities = "0000000000000000";
export const NATIVE_PRODUCT_RUNTIME_POLICY = Object.freeze({
  profile: "linux-pid-namespace-cgroup-v2-512m-v1",
  uid: 1,
  gid: 1,
  observed: Object.freeze({
    CapAmb: noCapabilities,
    CapBnd: noCapabilities,
    CapEff: noCapabilities,
    CapInh: noCapabilities,
    CapPrm: noCapabilities,
    NoNewPrivs: "1",
    Seccomp: "2",
  }),
});

export function encodeNativeDeploymentClaims(claims) {
  return new TextEncoder().encode(JSON.stringify([
    "legioncode:native-deployment-receipt:v1",
    claims.version, claims.workerVersionId, claims.accountId, claims.applicationId, claims.namespaceId,
    claims.imageReference, claims.imageDigest, claims.sourceCommit, claims.sourceReceiptSha256,
    claims.helperSha256, claims.policySha256, claims.policySourceSha256, claims.issuedAt, claims.expiresAt,
  ]));
}

export function encodeNativeRuntimePolicy({ profile, uid, gid, observed }) {
  // Go emits the policy struct fields in order and sorts the observation map.
  const ordered = Object.fromEntries(Object.keys(observed).sort().map(key => [key, observed[key]]));
  return new TextEncoder().encode(JSON.stringify({ profile, uid, gid, observed: ordered }));
}
