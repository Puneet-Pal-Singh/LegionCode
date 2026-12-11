import { useSyncExternalStore } from "react";

/** Device-only presentation state. Keep object snapshots stable between writes. */
export function preferenceStore<T>(
  key: string,
  defaults: T,
  decode: (raw: string) => T,
  encode: (value: T) => string = JSON.stringify,
) {
  let cached: T = defaults;
  let previous: string | null = null;
  let volatile = false;
  const eventName = key + "-changed";

  function read(): T {
    if (typeof window === "undefined") return defaults;
    if (volatile) return cached;
    let raw: string | null;
    try {
      raw = window.localStorage.getItem(key);
    } catch {
      return cached;
    }
    if (previous !== raw) {
      previous = raw;
      try {
        cached = raw === null ? defaults : decode(raw);
      } catch {
        cached = defaults;
      }
    }
    return cached;
  }

  function write(value: T): void {
    const raw = encode(value);
    try {
      window.localStorage.setItem(key, raw);
      volatile = false;
    } catch {
      // Even in private or quota-limited windows, keep the controls usable.
      volatile = true;
      window.dispatchEvent(new Event("legioncode:preference-save-failed"));
    }
    previous = raw;
    cached = value;
    window.dispatchEvent(new Event(eventName));
  }

  // A long transcript may have hundreds of consumers. Only read storage
  // on subscription, an explicit read, or a change to this particular key.
  const listeners = new Set<() => void>();
  function refresh() {
    read();
    for (const notify of listeners) notify();
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== null && event.key !== key) return;
    volatile = false;
    refresh();
  }

  function subscribe(notify: () => void) {
    if (!listeners.size) {
      window.addEventListener(eventName, refresh);
      window.addEventListener("storage", onStorage);
      read();
    }
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (listeners.size) return;
      window.removeEventListener(eventName, refresh);
      window.removeEventListener("storage", onStorage);
    };
  }

  const snapshot = () => listeners.size ? cached : read();
  return {
    read,
    write,
    reset: () => write(defaults),
    useValue: () => useSyncExternalStore(subscribe, snapshot, () => defaults),
    useField<K extends keyof T>(field: K) {
      return useSyncExternalStore(subscribe, () => snapshot()[field], () => defaults[field]);
    },
  };
}
