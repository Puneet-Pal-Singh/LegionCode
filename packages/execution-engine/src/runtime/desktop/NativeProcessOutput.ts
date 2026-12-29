/** Zero-based, half-open raw byte offsets. Null means capture was complete. */
export type CaptureGap = readonly [start: number, end: number] | null;

/** Bounded process output; lifecycle and physical exit remain owned by the guardian. */
export type LocalProcessOutput = {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  stdoutBytes?: number;
  stderrBytes?: number;
  captureGaps?: { stdout: CaptureGap; stderr: CaptureGap };
  preStart?: boolean;
  truncated: boolean;
  timedOut: boolean;
  outputClosed: boolean;
};
