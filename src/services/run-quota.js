import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * 按用户、按自然日（UTC 日期）限制「新发起 run」次数；0 或负数表示不限制。
 * 多 API 实例请使用 FORGE_REDIS_URL 由 Redis 计数（见 app 侧装配）。
 *
 * @param {{ filePath: string, dailyLimit: number }} opts
 */
export function createRunQuotaStore(opts) {
  const { filePath, dailyLimit } = opts;
  if (!dailyLimit || dailyLimit <= 0) {
    return {
      tryConsume: async () => ({ ok: /** @type {const} */ (true) }),
      refund: async () => {},
    };
  }
  const limit = dailyLimit;

  function todayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  /** @returns {{ day: string, users: Record<string, number> }} */
  function load() {
    if (!existsSync(filePath)) {
      return { day: todayKey(), users: {} };
    }
    try {
      const raw = readFileSync(filePath, "utf8");
      const j = JSON.parse(raw);
      const day = typeof j.day === "string" ? j.day : todayKey();
      const users = j.users && typeof j.users === "object" && !Array.isArray(j.users) ? j.users : {};
      if (day !== todayKey()) {
        return { day: todayKey(), users: {} };
      }
      return { day, users: /** @type {Record<string, number>} */ (users) };
    } catch {
      return { day: todayKey(), users: {} };
    }
  }

  /** @param {{ day: string, users: Record<string, number> }} data */
  function save(data) {
    writeFileSync(filePath, JSON.stringify(data, null, 0));
  }

  return {
    /** @param {string} userId */
    async tryConsume(userId) {
      const data = load();
      if (data.day !== todayKey()) {
        data.day = todayKey();
        data.users = {};
      }
      const n = data.users[userId] ?? 0;
      if (n >= limit) {
        return { ok: /** @type {const} */ (false) };
      }
      data.users[userId] = n + 1;
      save(data);
      return { ok: /** @type {const} */ (true) };
    },

    /** @param {string} userId */
    async refund(userId) {
      const data = load();
      if (data.day !== todayKey()) {
        return;
      }
      const n = data.users[userId] ?? 0;
      if (n <= 0) {
        return;
      }
      data.users[userId] = n - 1;
      save(data);
    },
  };
}
