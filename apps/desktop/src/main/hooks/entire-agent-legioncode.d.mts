export interface EntireConnection {
  readonly root: string;
  readonly dir: string;
  readonly entire: string;
  readonly path: string;
}
export function installConnector(source: string): Promise<void>;
export function connectorInstalled(): Promise<boolean>;
export function connection(repo: string): Promise<EntireConnection | null>;
export function activeConnection(repo: string): Promise<EntireConnection | null>;
export function disconnect(repo: string): Promise<void>;
export function appendTranscript(dir: string, id: string, rows: readonly unknown[]): Promise<number>;
