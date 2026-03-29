import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import Fastify from "fastify";
import IORedis from "ioredis";
import path from "node:path";
import { API_PREFIX, ErrorCodes, errorBody } from "@forge/contracts";
import { createTaskRunner } from "./executor/create-runner.js";
import { registerAdminLlmProfiles } from "./routes/admin-llm-profiles.js";
import { registerApplications } from "./routes/applications.js";
import { registerAuth } from "./routes/auth.js";
import { registerHealth } from "./routes/health.js";
import { registerIntegrations } from "./routes/integrations.js";
import { registerTasks } from "./routes/tasks.js";
import { createApplicationStore } from "./services/application-store.js";
import { createAuditLog } from "./services/audit-log.js";
import { createIdempotencyStore } from "./services/idempotency.js";
import { createRunJobQueue } from "./services/run-queue.js";
import { createRunQuotaStore } from "./services/run-quota.js";
import { getLlmProfilesForHealth } from "./services/llm-profile-status.js";
import { createLlmProfileStore } from "./services/llm-profile-store.js";
import {
  createRedisIdempotencyStore,
  createRedisRunQuotaStore,
  createRedisTaskCreateIdempotencyStore,
} from "./services/redis-sidecars.js";
import { createTaskCreateIdempotencyStore } from "./services/task-create-idempotency.js";
import { createFileTaskStore } from "./services/task-store-file.js";
import { attachLlmProfileValidationToTaskStore } from "./services/task-store-llm-wrap.js";
import { createTaskStoreFromEnv } from "./services/task-store-factory.js";
import { createUserStore } from "./services/user-store-file.js";

const JWT_SECRET =
  process.env.FORGE_JWT_SECRET || "dev-only-change-FORGE_JWT_SECRET-in-env-32b!!";

/**
 * @param {{
 *   logger?: boolean,
 *   dataDir?: string,
 *   llmProfileStore?: ReturnType<typeof createLlmProfileStore>,
 *   applicationStore?: ReturnType<typeof createApplicationStore>,
 *   userStore?: ReturnType<typeof createUserStore>,
 *   taskStore?: ReturnType<typeof createFileTaskStore> | ReturnType<typeof createTaskStoreFromEnv>,
 *   taskRunner?: ReturnType<typeof createTaskRunner>,
 *   runQueue?: Awaited<ReturnType<typeof createRunJobQueue>>,
 *   idempotency?: ReturnType<typeof createIdempotencyStore>,
 *   taskCreateIdempotency?: ReturnType<typeof createTaskCreateIdempotencyStore>,
 *   runQuota?: ReturnType<typeof createRunQuotaStore>,
 *   auditLog?: ReturnType<typeof createAuditLog>,
 * }} [opts]
 */
export async function buildApp(opts = {}) {
  const logger = opts.logger === false ? false : true;
  const app = Fastify({ logger });

  const dataDir =
    opts.dataDir ??
    (process.env.FORGE_DATA_DIR && String(process.env.FORGE_DATA_DIR).trim()
      ? String(process.env.FORGE_DATA_DIR).trim()
      : path.join(process.cwd(), "data"));

  const platformDbPath = path.join(dataDir, "platform.db");

  const llmProfileStore =
    opts.llmProfileStore ??
    createLlmProfileStore({
      filePath: platformDbPath,
    });

  const applicationStore =
    opts.applicationStore ?? createApplicationStore({ filePath: platformDbPath });

  const taskStoreRaw =
    opts.taskStore ??
    createTaskStoreFromEnv({
      dataDir,
      payloadExtras: {
        isValidLlmProfileId: (id) => llmProfileStore.isSelectable(id),
      },
    });
  const taskStore = opts.taskStore
    ? attachLlmProfileValidationToTaskStore(taskStoreRaw, llmProfileStore)
    : taskStoreRaw;

  const taskRunner = opts.taskRunner ?? createTaskRunner({ llmProfileStore });

  const userStore =
    opts.userStore ??
    createUserStore({
      filePath: path.join(dataDir, "users.json"),
    });

  const redisUrl = String(process.env.FORGE_REDIS_URL || "").trim();
  const useRedisSidecars =
    redisUrl.length > 0 &&
    String(process.env.FORGE_REDIS_SIDECARS || "true").toLowerCase() !== "false";

  /** @type {import("ioredis").default | null} */
  let appRedis = null;
  if (useRedisSidecars && redisUrl && !opts.idempotency && !opts.taskCreateIdempotency) {
    appRedis = new IORedis(redisUrl, { maxRetriesPerRequest: 20 });
  }

  const idempotency =
    opts.idempotency ??
    (appRedis ? createRedisIdempotencyStore(appRedis) : createIdempotencyStore());
  const taskCreateIdempotency =
    opts.taskCreateIdempotency ??
    (appRedis ? createRedisTaskCreateIdempotencyStore(appRedis) : createTaskCreateIdempotencyStore());

  const dailyRunQuotaLimit = Math.max(0, parseInt(String(process.env.FORGE_DAILY_RUN_QUOTA || "0"), 10) || 0);
  const runQuota =
    opts.runQuota ??
    (appRedis && dailyRunQuotaLimit > 0
      ? createRedisRunQuotaStore(appRedis, dailyRunQuotaLimit)
      : createRunQuotaStore({
          filePath: path.join(dataDir, "run-quota.json"),
          dailyLimit: dailyRunQuotaLimit,
        }));

  const auditLogPath =
    process.env.FORGE_AUDIT_LOG_PATH?.trim() ||
    (String(process.env.FORGE_ENABLE_AUDIT || "").toLowerCase() === "true"
      ? path.join(dataDir, "audit.jsonl")
      : null);
  const auditLog = opts.auditLog ?? createAuditLog({ filePath: auditLogPath });
  const productionAuditEnabled = Boolean(auditLogPath) || opts.auditLog != null;
  const taskStoreMode = String(process.env.FORGE_TASK_STORE || "file").toLowerCase();

  const runQueue =
    opts.runQueue ??
    (await createRunJobQueue({
      taskRunner,
      taskStore,
      redisUrl: process.env.FORGE_REDIS_URL,
    }));

  await app.register(cors, { origin: true });
  await app.register(jwt, {
    secret: JWT_SECRET,
    sign: { expiresIn: "7d" },
  });

  app.decorate("authenticate", async function authenticate(request, reply) {
    try {
      await request.jwtVerify();
    } catch {
      return reply.code(401).send(
        errorBody({
          code: ErrorCodes.UNAUTHORIZED,
          message: "invalid or missing token",
        }),
      );
    }
  });

  app.decorate("requireAdmin", async function requireAdmin(request, reply) {
    const u = /** @type {{ role?: string }} */ (request.user);
    if (u.role !== "admin") {
      return reply.code(403).send(
        errorBody({
          code: ErrorCodes.FORBIDDEN,
          message: "admin role required",
        }),
      );
    }
  });

  app.addHook("onClose", async () => {
    await runQueue.close?.();
    if (appRedis) {
      await appRedis.quit();
    }
    await userStore.close?.();
    await taskStore.close?.();
    await llmProfileStore.close?.();
    await applicationStore.close?.();
  });

  const bullAttempts = Math.max(1, parseInt(String(process.env.FORGE_BULLMQ_ATTEMPTS || "3"), 10) || 3);
  await registerHealth(app, API_PREFIX, {
    queueKind: runQueue.kind,
    embedQueueWorker:
      runQueue.kind === "bullmq" ? /** @type {{ embedWorker?: boolean }} */ (runQueue).embedWorker : undefined,
    getStats: async () => {
      const [users, tStats] = await Promise.all([
        userStore.countUsers?.() ?? Promise.resolve(0),
        taskStore.statsGlobal?.() ?? Promise.resolve({ taskCount: 0, runCount: 0 }),
      ]);
      return {
        users,
        tasks: tStats.taskCount,
        runs: tStats.runCount,
      };
    },
    production: {
      audit: productionAuditEnabled,
      dailyRunQuota: dailyRunQuotaLimit > 0 ? dailyRunQuotaLimit : null,
      billing: String(process.env.FORGE_BILLING_MODE || "off").trim() || "off",
      vendor:
        String(process.env.FORGE_VENDOR_LABEL || "").trim() ||
        (String(process.env.FORGE_OPENAI_API_KEY || "").trim() ? "openai" : "stub"),
      queueReliability:
        runQueue.kind === "bullmq"
          ? { attempts: bullAttempts, failedJobRetention: 500 }
          : null,
      taskStore: taskStoreMode,
      redisSidecars: Boolean(appRedis),
    },
    llmProfiles: getLlmProfilesForHealth(llmProfileStore),
  });
  await registerIntegrations(app, API_PREFIX, { llmProfileStore });
  await registerAdminLlmProfiles(app, API_PREFIX, { llmProfileStore });
  await registerAuth(app, API_PREFIX, {
    userStore,
    signToken: (user) =>
      app.jwt.sign({
        sub: user.id,
        role: user.role ?? "user",
      }),
    auditLog,
  });
  await registerTasks(app, API_PREFIX, {
    taskStore,
    taskRunner,
    runQueue,
    idempotency,
    taskCreateIdempotency,
    runQuota,
    auditLog,
  });
  await registerApplications(app, API_PREFIX, { applicationStore });

  return app;
}
