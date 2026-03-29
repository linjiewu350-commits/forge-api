#!/usr/bin/env node
/**
 * 独立 BullMQ Worker（与 API 分离部署时使用）。
 * 前置：FORGE_REDIS_URL；API 侧设置 FORGE_EMBED_BULL_WORKER=false 避免双消费。
 *
 * 必须与 API 共用同一任务存储（FORGE_TASK_STORE / FORGE_SQLITE_PATH / FORGE_TASKS_PATH）与 platform.db（LLM 配置）。
 */
import path from "node:path";
import { createTaskRunner } from "./executor/create-runner.js";
import { createLlmProfileStore } from "./services/llm-profile-store.js";
import { runStandaloneBullWorker } from "./services/run-queue.js";
import { createTaskStoreFromEnv } from "./services/task-store-factory.js";

const redisUrl = process.env.FORGE_REDIS_URL;
if (!redisUrl?.trim()) {
  console.error("[forge-worker] 缺少 FORGE_REDIS_URL");
  process.exit(1);
}

const dataDir =
  process.env.FORGE_DATA_DIR && String(process.env.FORGE_DATA_DIR).trim()
    ? String(process.env.FORGE_DATA_DIR).trim()
    : path.join(process.cwd(), "data");
const llmProfileStore = createLlmProfileStore({
  filePath: path.join(dataDir, "platform.db"),
});
const taskStore = createTaskStoreFromEnv({
  dataDir,
  payloadExtras: {
    isValidLlmProfileId: (id) => llmProfileStore.isSelectable(id),
  },
});
const taskRunner = createTaskRunner({ llmProfileStore });

const handle = await runStandaloneBullWorker({ taskStore, taskRunner, redisUrl });

async function shutdown() {
  await handle.close();
  await taskStore.close?.();
  await llmProfileStore.close?.();
}

process.on("SIGINT", () => {
  void shutdown().then(() => process.exit(0));
});
process.on("SIGTERM", () => {
  void shutdown().then(() => process.exit(0));
});
