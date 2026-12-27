import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  statfsSync,
} from "node:fs";
import { cloudHarnessStatus } from "./availability";

// Inspect only fixed image paths. Ownership and mode detect drift but cannot
// attest image contents or exclude replacement by privileged checkout code.
function checkImageFile(path: string) {
  let current = "";
  for (const part of path.slice(1).split("/")) {
    current += "/" + part;
    const info = lstatSync(current);
    if (
      info.uid !== 0 ||
      (info.mode & 0o022) !== 0 ||
      !(current === path ? info.isFile() : info.isDirectory())
    )
      throw new Error("Unexpected harness status installation");
  }
}

// Do not create a scope, write to cgroup.kill or infer tree ownership from
// visibility. Even writable controls say nothing about escaped descendants.
function cgroupAccess() {
  const root = "/sys/fs/cgroup";
  try {
    if (statfsSync(root).type !== 0x63677270) return "not_v2";
  } catch {
    return "unobservable";
  }
  try {
    accessSync(root + "/cgroup.events", constants.R_OK);
    accessSync(root + "/cgroup.kill", constants.W_OK);
    return "controls_accessible";
  } catch {
    return "controls_inaccessible";
  }
}

// One response on private stdout. Never load a driver or inspect a checkout.
const status = readFileSync("/proc/self/status", "utf8");
if (
  process.getuid?.() !== 65532 ||
  process.getgid?.() !== 65532 ||
  process.getgroups?.().some((group) => group !== 65532) ||
  !/^NoNewPrivs:[ \t]+1$/m.test(status) ||
  !["CapEff", "CapPrm", "CapAmb"].every((field) =>
    new RegExp("^" + field + ":[ \t]+0+$", "m").test(status),
  )
) {
  throw new Error("Cloud harness status requires its dedicated identity");
}
checkImageFile("/usr/local/bin/node");
checkImageFile("/opt/legioncode/harness-host/status.mjs");
process.stdout.write(JSON.stringify(cloudHarnessStatus(cgroupAccess())));
