import type { NativeContainerDeploymentEvidence } from "./NativeContainerDeploymentReader";

export const NATIVE_DEPLOYMENT_MAX_LIFETIME_MS: number;
export const NATIVE_PRODUCT_RUNTIME_POLICY: Readonly<{
  profile: "linux-pid-namespace-cgroup-v2-512m-v1";
  uid: 1;
  gid: 1;
  observed: Readonly<{
    CapAmb: "0000000000000000";
    CapBnd: "0000000000000000";
    CapEff: "0000000000000000";
    CapInh: "0000000000000000";
    CapPrm: "0000000000000000";
    NoNewPrivs: "1";
    Seccomp: "2";
  }>;
}>;

export function encodeNativeDeploymentClaims(claims: NativeContainerDeploymentEvidence): Uint8Array<ArrayBuffer>;
export function encodeNativeRuntimePolicy(policy: typeof NATIVE_PRODUCT_RUNTIME_POLICY): Uint8Array<ArrayBuffer>;
