import path from "node:path";
import { createFileTaskStore } from "./task-store-file.js";
import { createSqliteTaskStore } from "./task-store-sqlite.js";

/**
 * 与 `index.js` / `worker.js` 共用：按环境选择任务持久化后端。
 * @param {{
 *   dataDir?: string,
 *   payloadExtras?: { isValidLlmProfileId?: (id: string) => boolean },
 * }} [opts]
 */
export function createTaskStoreFromEnv(opts = {}) {
  const dataDir =
    opts.dataDir ?? (process.env.FORGE_DATA_DIR || path.join(process.cwd(), "data"));
  const legacyPath = process.env.FORGE_TASKS_PATH || path.join(dataDir, "tasks.json");
  const mode = String(process.env.FORGE_TASK_STORE || "file").toLowerCase();
  const payloadExtras = opts.payloadExtras;
  if (mode === "sqlite") {
    const sqlitePath = process.env.FORGE_SQLITE_PATH || path.join(dataDir, "forge.db");
    return createSqliteTaskStore({
      filePath: sqlitePath,
      legacyJsonPath: legacyPath,
      payloadExtras,
    });
  }
  return createFileTaskStore({ filePath: legacyPath, payloadExtras });
}
