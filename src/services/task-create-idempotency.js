/** 创建任务幂等：键为 userId + Idempotency-Key → taskId（内存版；多实例请用 Redis）。 */

const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 3000;

/**
 * @typedef {{ taskId: string, createdAt: number }} CreateIdemRecord
 */

export function createTaskCreateIdempotencyStore() {
  /** @type {Map<string, CreateIdemRecord>} */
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
   * @param {string} key
   */
  function slot(userId, key) {
    return `${userId}:${key}`;
  }

  return {
    /**
     * @param {string} userId
     * @param {string} key
     * @returns {Promise<CreateIdemRecord | undefined>}
     */
    async get(userId, key) {
      const sk = slot(userId, key);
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
     * @param {string} key
     * @param {string} taskId
     * @returns {Promise<void>}
     */
    async set(userId, key, taskId) {
      prune();
      map.set(slot(userId, key), { taskId, createdAt: Date.now() });
    },
  };
}
