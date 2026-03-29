import { executeTaskRunCore } from "../executor/run-core.js";
import { scheduleTaskRun } from "../executor/schedule-run.js";

const QUEUE_NAME = "forge-task-runs";

/**
 * @param {{
 *   taskRunner: {
 *     run: (s: object) => Promise<Record<string, unknown>>,
 *     getDelayMsBeforeExecute: (s: object) => number,
 *   },
 *   taskStore: object,
 *   redisUrl?: string | null,
 *   embedWorker?: boolean,
 * }} opts
 */
export async function createRunJobQueue(opts) {
  const { taskRunner, taskStore, redisUrl } = opts;
  const embedWorker =
    opts.embedWorker ?? String(process.env.FORGE_EMBED_BULL_WORKER || "").toLowerCase() !== "false";
  const url = typeof redisUrl === "string" ? redisUrl.trim() : "";

  if (!url) {
    return {
      kind: "inline",
      /**
       * @param {{
       *   userId: string,
       *   taskId: string,
       *   runId: string,
       *   taskSnapshot: object,
       * }} payload
       */
      async enqueue(payload) {
        scheduleTaskRun({
          taskStore,
          userId: payload.userId,
          taskId: payload.taskId,
          runId: payload.runId,
          taskSnapshot: /** @type {{ title: string, capabilityId: string, kindId: string, payload: Record<string, unknown> }} */ (
            payload.taskSnapshot
          ),
          runner: taskRunner,
        });
      },
      async close() {},
    };
  }

  const IORedis = (await import("ioredis")).default;
  const { Queue, Worker } = await import("bullmq");

  const queueConnection = new IORedis(url, { maxRetriesPerRequest: null });

  const processor = async (/** @type {{ data: { delayMs?: number } & Record<string, unknown> }} */ job) => {
    const { delayMs, userId, taskId, runId, taskSnapshot } = job.data;
    if (typeof delayMs === "number" && delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    await executeTaskRunCore({
      taskStore,
      userId,
      taskId,
      runId,
      taskSnapshot,
      runner: taskRunner,
    });
  };

  const queue = new Queue(QUEUE_NAME, { connection: queueConnection });
  const bullAttempts = Math.max(1, parseInt(String(process.env.FORGE_BULLMQ_ATTEMPTS || "3"), 10) || 3);

  /** @type {import("bullmq").Worker | null} */
  let worker = null;
  let workerConnection = null;

  if (embedWorker) {
    workerConnection = new IORedis(url, { maxRetriesPerRequest: null });
    worker = new Worker(QUEUE_NAME, processor, {
      connection: workerConnection,
      concurrency: 4,
    });
    worker.on("failed", (job, err) => {
      console.error("[forge-api] BullMQ job failed:", job?.id, err);
    });
  }

  return {
    kind: "bullmq",
    embedWorker,
    /**
     * @param {{
     *   userId: string,
     *   taskId: string,
     *   runId: string,
     *   taskSnapshot: object,
     * }} payload
     */
    async enqueue(payload) {
      const delayMs = taskRunner.getDelayMsBeforeExecute(
        /** @type {{ capabilityId: string, kindId: string }} */ (payload.taskSnapshot),
      );
      await queue.add(
        "run",
        { ...payload, delayMs },
        {
          attempts: bullAttempts,
          backoff: { type: "exponential", delay: 4000 },
          removeOnComplete: { count: 1000 },
          removeOnFail: { count: 500 },
        },
      );
    },
    async close() {
      if (worker) {
        await worker.close();
      }
      await queue.close();
      queueConnection.disconnect();
      if (workerConnection) {
        workerConnection.disconnect();
      }
    },
  };
}

/**
 * 独立进程：仅消费 `forge-task-runs`，需与 API 共用同一 `FORGE_DATA_DIR` / tasks 文件路径。
 * @param {{
 *   taskStore: object,
 *   taskRunner: { run: (s: object) => Promise<Record<string, unknown>>, getDelayMsBeforeExecute: (s: object) => number },
 *   redisUrl?: string | null,
 * }} opts
 */
export async function runStandaloneBullWorker(opts) {
  const { taskStore, taskRunner, redisUrl } = opts;
  const url = typeof redisUrl === "string" ? redisUrl.trim() : "";
  if (!url) {
    throw new Error("FORGE_REDIS_URL is required for standalone worker");
  }

  const IORedis = (await import("ioredis")).default;
  const { Worker } = await import("bullmq");

  const connection = new IORedis(url, { maxRetriesPerRequest: null });

  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const { delayMs, userId, taskId, runId, taskSnapshot } = job.data;
      if (typeof delayMs === "number" && delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      await executeTaskRunCore({
        taskStore,
        userId,
        taskId,
        runId,
        taskSnapshot,
        runner: taskRunner,
      });
    },
    { connection, concurrency: 4 },
  );

  worker.on("failed", (job, err) => {
    console.error("[forge-worker] job failed:", job?.id, err);
  });

  console.info(`[forge-worker] queue=${QUEUE_NAME} concurrency=4`);

  return {
    async close() {
      await worker.close();
      connection.disconnect();
    },
  };
}
