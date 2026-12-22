import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

/** Runs one request with its own cache; `app.ts` wraps every request in it. */
export function runWithRequestCache<T>(run: () => T): T {
  return store.run(new Map(), run);
}

/** Loads once per request and key. Outside a request every call loads. */
export function cachedPerRequest<T>(key: string, load: () => Promise<T>): Promise<T> {
  const cache = store.getStore();
  if (!cache) {
    return load();
  }
  let value = cache.get(key) as Promise<T> | undefined;
  if (!value) {
    value = load();
    cache.set(key, value);
  }
  return value;
}
