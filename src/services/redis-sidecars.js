const RUN_IDEM_PREFIX = "forge:v05:idem:run:";
const TASK_CREATE_IDEM_PREFIX = "forge:v05:idem:task:";
const RUN_QUOTA_PREFIX = "forge:v05:quota:run:";
const IDEM_TTL_SEC = 86400;

/**
 * @param {import("ioredis").default} redis
 */
export function createRedisIdempotencyStore(redis) {
  return {
    /**
     * @param {string} userId
     * @param {string} taskId
     * @param {string} key
     */
    async get(userId, taskId, key) {
      const runId = await redis.get(`${RUN_IDEM_PREFIX}${userId}:${taskId}:${key}`);
      if (!runId || typeof runId !== "string") {
        return undefined;
      }
      return { runId, createdAt: 0 };
    },

    /**
     * @param {string} userId
     * @param {string} taskId
     * @param {string} key
     * @param {string} runId
     */
    async set(userId, taskId, key, runId) {
      await redis.setex(`${RUN_IDEM_PREFIX}${userId}:${taskId}:${key}`, IDEM_TTL_SEC, runId);
    },
  };
}

/**
 * @param {import("ioredis").default} redis
 */
export function createRedisTaskCreateIdempotencyStore(redis) {
  return {
    /**
     * @param {string} userId
     * @param {string} key
     */
    async get(userId, key) {
      const taskId = await redis.get(`${TASK_CREATE_IDEM_PREFIX}${userId}:${key}`);
      if (!taskId || typeof taskId !== "string") {
        return undefined;
      }
      return { taskId, createdAt: 0 };
    },

    /**
     * @param {string} userId
     * @param {string} key
     * @param {string} taskId
     */
    async set(userId, key, taskId) {
      await redis.setex(`${TASK_CREATE_IDEM_PREFIX}${userId}:${key}`, IDEM_TTL_SEC, taskId);
    },
  };
}

function utcDayKey() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * @param {import("ioredis").default} redis
 * @param {number} dailyLimit
 */
export function createRedisRunQuotaStore(redis, dailyLimit) {
  if (!dailyLimit || dailyLimit <= 0) {
    return {
      tryConsume: async () => ({ ok: /** @type {const} */ (true) }),
      refund: async () => {},
    };
  }
  const limit = dailyLimit;

  return {
    /** @param {string} userId */
    async tryConsume(userId) {
      const day = utcDayKey();
      const key = `${RUN_QUOTA_PREFIX}${userId}:${day}`;
      const n = await redis.incr(key);
      if (n === 1) {
        const now = Date.now();
        const nextMidnightUtc = Date.UTC(
          new Date().getUTCFullYear(),
          new Date().getUTCMonth(),
          new Date().getUTCDate() + 1,
          0,
          0,
          0,
          0,
        );
        const ttlSec = Math.max(60, Math.ceil((nextMidnightUtc - now) / 1000) + 120);
        await redis.expire(key, ttlSec);
      }
      if (n > limit) {
        await redis.decr(key);
        return { ok: /** @type {const} */ (false) };
      }
      return { ok: /** @type {const} */ (true) };
    },

    /** @param {string} userId */
    async refund(userId) {
      const key = `${RUN_QUOTA_PREFIX}${userId}:${utcDayKey()}`;
      const v = await redis.get(key);
      const n = v ? parseInt(String(v), 10) : 0;
      if (n > 0) {
        await redis.decr(key);
      }
    },
  };
}
