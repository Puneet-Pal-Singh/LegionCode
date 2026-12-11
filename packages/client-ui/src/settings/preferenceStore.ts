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

  function subscribe(notify: () => void) {
    function onStorage(event: StorageEvent) {
      if (event.key !== null && event.key !== key) return;
      volatile = false;
      previous = null;
      cached = defaults;
      notify();
    }
    window.addEventListener(eventName, notify);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(eventName, notify);
      window.removeEventListener("storage", onStorage);
    };
  }

  return {
    read,
    write,
    reset: () => write(defaults),
    useValue: () => useSyncExternalStore(subscribe, read, () => defaults),
  };
}
