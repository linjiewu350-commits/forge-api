/** 默认保留 24h，最多约 3000 条；进程内，多实例不共享。生产请配 FORGE_REDIS_URL 使用 Redis 实现。 */

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 3000;

/**
 * @typedef {{ runId: string, createdAt: number }} IdemRecord
 */

export function createIdempotencyStore() {
  /** @type {Map<string, IdemRecord>} */
  const map = new Map();

  function prune() {
    if (map.size <= MAX_ENTRIES) {
      return;
    }
    const entries = [...map.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
    while (map.size > MAX_ENTRIES * 0.8 && entries.length > 0) {
      const [k] = entries.shift();
      if (k) {
        map.delete(k);
      }
    }
  }

  /**
   * @param {string} userId
   * @param {string} taskId
   * @param {string} key
   */
  function slotKey(userId, taskId, key) {
    return `${userId}:${taskId}:${key}`;
  }

  return {
    /**
     * @param {string} userId
     * @param {string} taskId
     * @param {string} key
     * @returns {Promise<IdemRecord | undefined>}
     */
    async get(userId, taskId, key) {
      const sk = slotKey(userId, taskId, key);
      const rec = map.get(sk);
      if (!rec) {
        return undefined;
      }
      if (Date.now() - rec.createdAt > TTL_MS) {
        map.delete(sk);
        return undefined;
      }
      return rec;
    },

    /**
     * @param {string} userId
     * @param {string} taskId
     * @param {string} key
     * @param {string} runId
     * @returns {Promise<void>}
     */
    async set(userId, taskId, key, runId) {
      prune();
      map.set(slotKey(userId, taskId, key), { runId, createdAt: Date.now() });
    },
  };
}
