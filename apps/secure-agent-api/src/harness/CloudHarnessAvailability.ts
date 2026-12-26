import { CLOUD_HARNESS_AVAILABILITY } from "../../container-tools/harness/availability";
export { CLOUD_HARNESS_AVAILABILITY };

export class CloudHarnessUnavailableError extends Error {
  readonly code = CLOUD_HARNESS_AVAILABILITY.code;
  constructor() {
    super(CLOUD_HARNESS_AVAILABILITY.code);
    this.name = "CloudHarnessUnavailableError";
  }
}

export function assertCloudHarnessLaunchAvailable(): void {
  throw new CloudHarnessUnavailableError();
}
