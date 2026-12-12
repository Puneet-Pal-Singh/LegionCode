import { McpNotice, serverRecord, type McpServer } from "./endpoint";

const records = serverRecord.array().max(32);
const store = "endpoints";

// Keep only non-secret metadata in a browser profile, scoped to a verified account.
// Each mutation reads the current list within the same IndexedDB transaction.
export function preferences(account: string, change?: (current: McpServer[]) => McpServer[]) {
  return new Promise<McpServer[]>((resolve, reject) => {
    const failure = () => reject(new McpNotice("Cannot access MCP servers. Check browser storage permissions."));
    const request = indexedDB.open("legioncode.web.mcp", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onerror = failure;
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(store, change ? "readwrite" : "readonly");
      db.close();
      transaction.onabort = failure;
      const table = transaction.objectStore(store);
      const read = table.get(account);
      read.onsuccess = () => {
        try {
          const current = records.parse(read.result ?? []);
          const next = change ? records.parse(change(current)) : current;
          if (change) table.put(next, account);
          transaction.oncomplete = () => resolve(next);
        } catch (error) {
          reject(error instanceof McpNotice ? error : new McpNotice("Invalid MCP server preferences."));
          transaction.abort();
        }
      };
    };
  });
}
