/**
 * In-memory stand-in for the Workers KV binding, for local runs and tests.
 * Same three methods the bot uses: get, put (with expirationTtl), delete.
 */
export function memoryKV() {
  const store = new Map();
  return {
    async get(key) {
      const hit = store.get(key);
      if (!hit) return null;
      if (hit.expires && hit.expires < Date.now()) {
        store.delete(key);
        return null;
      }
      return hit.value;
    },
    async put(key, value, opts) {
      const ttl = opts && opts.expirationTtl;
      store.set(key, { value, expires: ttl ? Date.now() + ttl * 1000 : null });
    },
    async delete(key) {
      store.delete(key);
    },
  };
}
