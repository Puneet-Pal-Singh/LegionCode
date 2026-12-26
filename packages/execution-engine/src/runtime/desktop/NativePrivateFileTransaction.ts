import type { Writable } from "node:stream";

/** Channel owned by NativeFilesystemBridge; this module launches no process. */
export interface NativePrivateTransactionChannel {
  read(length: number): Promise<Buffer>;
  length(maximum: number): Promise<number>;
  tag(expected: number): Promise<void>;
}

export interface NativePrivateFileTransaction {
  readonly privateDirectory: string;
  readonly originalExists: boolean;
  readonly finalized: boolean;
  readonly finalization: "published" | "aborted" | "quarantined" | undefined;
  filePath(name: string): string;
  verify(): Promise<void>;
  inspectExecutables(paths: readonly string[]): Promise<readonly (0 | 1 | 2)[]>;
  /** Entry kinds under the held root: absent, regular, directory, symlink, unsupported. */
  inspectEntries(
    paths: readonly string[],
  ): Promise<readonly (0 | 1 | 2 | 3 | 4)[]>;
  publish(source: string): Promise<void>;
  abort(): Promise<void>;
  /** Close while retaining the owned lock and private recovery evidence. */
  quarantine(): Promise<void>;
}

function leaf(name: string): void {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    /[\0/\\]/u.test(name) ||
    Buffer.byteLength(name) > 200
  )
    throw new Error("Private file transaction requires a bounded leaf name");
}
export function validatePrivateDirectoryPath(path: string): void {
  if (
    !path ||
    Buffer.byteLength(path) > 500 ||
    path.startsWith("/") ||
    /[\0\\]/u.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..") ||
    Buffer.from(path).toString("utf8") !== path
  )
    throw new Error("Private file transaction requires a rooted relative path");
}
function frame(value: string): Buffer {
  const bytes = Buffer.from(value),
    length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}
function validateInspectionPath(path: string): void {
  // Native T accepts absolute names ONLY beneath its verified gitdir/common
  // handles. This does not grant ordinary file tools access to metadata.
  validatePrivateDirectoryPath(path.startsWith("/") ? path.slice(1) : path);
}
function send(pipe: Writable, bytes: Buffer): Promise<void> {
  return new Promise((resolve, reject) =>
    pipe.write(bytes, (error?: Error | null) =>
      error ? reject(error) : resolve(),
    ),
  );
}

export async function openNativePrivateFileTransaction(options: {
  readonly directory: string;
  readonly file: string;
  readonly expectedIdentity: string;
  readonly expectedDirectory: string;
  readonly expectedCommonDirectory: string;
  readonly expectedStorageIdentity: string;
  readonly reader: NativePrivateTransactionChannel;
  readonly pipe: Writable;
  readonly beforePublish: () => Promise<void>;
  readonly assertActiveAdmission?: () => void;
  readonly assertSettlementAdmission?: () => void;
}): Promise<NativePrivateFileTransaction> {
  leaf(options.file);
  options.assertActiveAdmission?.();
  await send(
    options.pipe,
    Buffer.concat([
      frame(options.file),
      frame(options.expectedIdentity),
      frame(options.expectedDirectory),
      frame(options.expectedCommonDirectory),
      frame(options.expectedStorageIdentity),
    ]),
  );
  await options.reader.tag(84);
  const exists = (await options.reader.read(1))[0];
  if (exists !== 0 && exists !== 1)
    throw new Error("Invalid native transaction source state");
  const name = (
    await options.reader.read(await options.reader.length(128))
  ).toString("utf8");
  if (!/^\.legioncode-transaction-[a-f0-9]{32}$/u.test(name))
    throw new Error("Invalid private directory receipt");
  const metadataDirectory = (
    await options.reader.read(await options.reader.length(500))
  ).toString("utf8");
  if (metadataDirectory !== options.expectedDirectory)
    throw new Error("Private transaction belongs to different Git metadata");
  const directory = `${metadataDirectory}/${name}`;
  let finalization: NativePrivateFileTransaction["finalization"];
  const active = () => {
    if (finalization !== undefined)
      throw new Error("Native private file transaction is already closed");
  };
  const finish = async (tag: "A" | "Q") => {
    active();
    await send(options.pipe, Buffer.from(tag));
    await options.reader.tag(tag.charCodeAt(0));
    finalization = tag === "A" ? "aborted" : "quarantined";
  };
  return {
    privateDirectory: directory,
    originalExists: exists === 1,
    get finalized() {
      return finalization !== undefined;
    },
    get finalization() {
      return finalization;
    },
    filePath(name) {
      leaf(name);
      return `${directory}/${name}`;
    },
    async verify() {
      active();
      await send(options.pipe, Buffer.from("V"));
      await options.reader.tag(86);
    },
    async inspectExecutables(paths) {
      active();
      if (paths.length > 32)
        throw new Error("Private executable inspection exceeds its bound");
      const answers: (0 | 1 | 2)[] = [];
      for (const path of paths) {
        validateInspectionPath(path);
        await send(
          options.pipe,
          Buffer.concat([Buffer.from("H"), frame(path)]),
        );
        await options.reader.tag(72);
        const answer = (await options.reader.read(1))[0];
        if (answer !== 0 && answer !== 1 && answer !== 2)
          throw new Error("Invalid private executable receipt");
        answers.push(answer);
      }
      return answers;
    },
    async inspectEntries(paths) {
      active();
      if (paths.length > 32)
        throw new Error("Private entry inspection exceeds its bound");
      const answers: (0 | 1 | 2 | 3 | 4)[] = [];
      for (const path of paths) {
        validateInspectionPath(path);
        await send(
          options.pipe,
          Buffer.concat([Buffer.from("K"), frame(path)]),
        );
        await options.reader.tag(75);
        const answer = (await options.reader.read(1))[0];
        if (
          answer !== 0 &&
          answer !== 1 &&
          answer !== 2 &&
          answer !== 3 &&
          answer !== 4
        )
          throw new Error("Invalid private entry receipt");
        answers.push(answer);
      }
      return answers;
    },
    async publish(source) {
      active();
      leaf(source);
      await options.beforePublish();
      options.assertSettlementAdmission?.();
      await send(
        options.pipe,
        Buffer.concat([Buffer.from("P"), frame(source)]),
      );
      await options.reader.tag(80);
      finalization = "published";
    },
    abort: () => finish("A"),
    quarantine: () => finish("Q"),
  };
}
