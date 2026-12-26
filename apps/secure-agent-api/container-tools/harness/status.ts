import { CLOUD_HARNESS_AVAILABILITY } from "./availability";

// One response on the supervisor's private stdout. Never load a driver, bind
// a port, read a checkout or accept caller-provided commands or credentials.
if (
  process.getuid?.() !== 65532 ||
  process.getgid?.() !== 65532 ||
  process.getgroups?.().some((group) => group !== 65532)
) {
  throw new Error("Cloud harness status requires its dedicated identity");
}
process.stdout.write(JSON.stringify(CLOUD_HARNESS_AVAILABILITY));
