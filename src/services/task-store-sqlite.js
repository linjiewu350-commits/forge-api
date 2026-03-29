import Database from "better-sqlite3";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { decodeTaskCursor, encodeTaskCursor, normalizeListLimit } from "./pagination-cursor.js";
import {
  ALLOWED_CAPABILITIES,
  normalizeTask,
  slimTaskForList,
} from "./task-store-file.js";
import { assertKindAllowedForCapability, assertPayloadShapeForCreate } from "./task-kind-policy.js";

/**
 * @param {string} legacyPath
 * @returns {{ seq: number, tasksById: Record<string, unknown> } | null}
 */
function loadLegacyJson(legacyPath) {
  if (!existsSync(legacyPath)) {
    return null;
  }
  try {
    const raw = readFileSync(legacyPath, "utf8");
    const data = JSON.parse(raw);
    const seq = typeof data.seq === "number" && data.seq >= 0 ? data.seq : 0;
    const tasksById =
      data.tasksById && typeof data.tasksById === "object" ? data.tasksById : {};
    return { seq, tasksById };
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   filePath: string,
 *   legacyJsonPath?: string | null,
 *   payloadExtras?: { isValidLlmProfileId?: (id: string) => boolean },
 * }} opts
 */
export function createSqliteTaskStore(opts) {
  const { filePath, legacyJsonPath, payloadExtras } = opts;
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  mkdirSync(dir, { recursive: true });

  const db = new Database(resolved);
  db.pragma("journal_mode = WAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS forge_meta (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      capability_id TEXT NOT NULL,
      kind_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      runs_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_user_updated ON tasks (user_id, updated_at DESC, id DESC);
  `);

  const rowCount = /** @type {{ c: number }} */ (db.prepare("SELECT COUNT(*) AS c FROM tasks").get())
    .c;
  if (rowCount === 0 && legacyJsonPath) {
    const legacy = loadLegacyJson(path.resolve(legacyJsonPath));
    if (legacy) {
      const insert = db.prepare(`
        INSERT INTO tasks (id, user_id, title, status, capability_id, kind_id, payload_json, runs_json, created_at, updated_at)
        VALUES (@id, @user_id, @title, @status, @capability_id, @kind_id, @payload_json, @runs_json, @created_at, @updated_at)
      `);
      let maxSeq = legacy.seq;
      const run = db.transaction(() => {
        for (const raw of Object.values(legacy.tasksById)) {
          const t = normalizeTask(raw);
          if (!t?.id) {
            continue;
          }
          const tm = /^tsk_(\d+)$/.exec(t.id);
          if (tm) {
            maxSeq = Math.max(maxSeq, parseInt(tm[1], 10));
          }
          for (const r of t.runs || []) {
            const rm = /^run_(\d+)$/.exec(/** @type {{ id?: string }} */ (r).id || "");
            if (rm) {
              maxSeq = Math.max(maxSeq, parseInt(rm[1], 10));
            }
          }
          insert.run({
            id: t.id,
            user_id: t.userId,
            title: t.title,
            status: t.status,
            capability_id: t.capabilityId,
            kind_id: t.kindId,
            payload_json: JSON.stringify(t.payload),
            runs_json: JSON.stringify(t.runs),
            created_at: t.createdAt,
            updated_at: t.updatedAt,
          });
        }
        db.prepare("INSERT OR REPLACE INTO forge_meta (k, v) VALUES ('seq', ?)").run(String(maxSeq));
      });
      run();
      console.info("[forge-api] migrated legacy tasks.json into SQLite:", legacyJsonPath);
    }
  }

  const getSeqStmt = db.prepare("SELECT v FROM forge_meta WHERE k = 'seq'");
  const setSeqStmt = db.prepare("INSERT OR REPLACE INTO forge_meta (k, v) VALUES ('seq', ?)");

  /** 须在 `db.transaction` 内调用，与文件存储一样共用单调 seq。 */
  function allocSeq() {
    const row = getSeqStmt.get();
    let s = row ? parseInt(/** @type {{ v: string }} */ (row).v, 10) || 0 : 0;
    s += 1;
    setSeqStmt.run(String(s));
    return s;
  }

  const selFull = db.prepare(`
    SELECT * FROM tasks WHERE id = ? AND user_id = ?
  `);

  const listStmt = db.prepare(`
    SELECT * FROM tasks
    WHERE user_id = @uid
      AND (@cap IS NULL OR capability_id = @cap)
      AND (
        @cu IS NULL
        OR updated_at < @cu
        OR (updated_at = @cu AND id < @ci)
      )
    ORDER BY updated_at DESC, id DESC
    LIMIT @lim
  `);

  /** @param {import("better-sqlite3").Statement.Meta} _row */
  function rowToTask(_row) {
    const row = /** @type {Record<string, string>} */ (_row);
    let payload = {};
    let runs = [];
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      payload = {};
    }
    try {
      const arr = JSON.parse(row.runs_json);
      runs = Array.isArray(arr) ? arr : [];
    } catch {
      runs = [];
    }
    return normalizeTask({
      id: row.id,
      userId: row.user_id,
      title: row.title,
      status: row.status,
      capabilityId: row.capability_id,
      kindId: row.kind_id,
      payload,
      runs,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  return {
    /**
     * @param {{
     *   userId: string,
     *   capabilityId?: string,
     *   limit?: number,
     *   cursor?: string | null,
     * }} query
     */
    async list(query) {
      const cap =
        typeof query.capabilityId === "string" && query.capabilityId.length > 0
          ? query.capabilityId
          : null;
      const limit = normalizeListLimit(query.limit);
      const cur = decodeTaskCursor(query.cursor ?? null);
      const lim = limit + 1;
      const rows = listStmt.all({
        uid: query.userId,
        cap,
        cu: cur ? cur.updatedAt : null,
        ci: cur ? cur.id : null,
        lim,
      });
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const page = pageRows
        .map((r) => rowToTask(r))
        .filter(Boolean)
        .map(/** @type {*} */ (slimTaskForList));
      const last = pageRows.length > 0 ? rowToTask(pageRows[pageRows.length - 1]) : null;
      const nextCursor =
        hasMore && last
          ? encodeTaskCursor({ updatedAt: last.updatedAt, id: last.id })
          : null;
      return { tasks: page, nextCursor };
    },

    /**
     * @param {string} userId
     * @param {unknown} body
     */
    async create(userId, body) {
      const b = /** @type {Record<string, unknown>} */ (body || {});
      const title = String(b.title || "").trim();
      if (!title) {
        const err = new Error("title required");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      const capabilityId = String(b.capabilityId ?? "content").trim() || "content";
      if (!ALLOWED_CAPABILITIES.has(capabilityId)) {
        const err = new Error("unknown capabilityId");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      const kindId = String(b.kindId ?? "generic").trim() || "generic";
      assertKindAllowedForCapability(capabilityId, kindId);
      let payload = b.payload;
      if (payload != null && (typeof payload !== "object" || Array.isArray(payload))) {
        const err = new Error("payload must be a JSON object");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      if (!payload || typeof payload !== "object") {
        payload = {};
      }
      assertPayloadShapeForCreate(
        capabilityId,
        kindId,
        /** @type {Record<string, unknown>} */ (payload),
        payloadExtras ?? {},
      );
      const now = new Date().toISOString();
      const ins = db.prepare(
        `
        INSERT INTO tasks (id, user_id, title, status, capability_id, kind_id, payload_json, runs_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      );
      const created = db.transaction(() => {
        const id = `tsk_${allocSeq()}`;
        ins.run(
          id,
          userId,
          title,
          "open",
          capabilityId,
          kindId,
          JSON.stringify(payload),
          "[]",
          now,
          now,
        );
        return rowToTask(db.prepare("SELECT * FROM tasks WHERE id = ?").get(id));
      })();
      return /** @type {NonNullable<typeof created>} */ (created);
    },

    /**
     * @param {string} userId
     * @param {string} taskId
     */
    async get(userId, taskId) {
      const row = selFull.get(taskId, userId);
      if (!row) {
        return undefined;
      }
      return rowToTask(row) ?? undefined;
    },

    /**
     * @param {string} userId
     * @param {string} taskId
     * @param {{
     *   startedAt: string,
     *   finishedAt: string,
     *   status: string,
     *   summary: string,
     *   detail: Record<string, unknown>,
     *   taskStatusAfter?: string,
     * }} record
     */
    async addRun(userId, taskId, record) {
      const run = db.transaction(() => {
        const row = selFull.get(taskId, userId);
        if (!row) {
          return undefined;
        }
        const t = rowToTask(row);
        if (!t) {
          return undefined;
        }
        const runId = `run_${allocSeq()}`;
        const runRow = {
          id: runId,
          startedAt: record.startedAt,
          finishedAt: record.finishedAt,
          status: record.status,
          summary: record.summary,
          detail: record.detail,
        };
        const list = Array.isArray(t.runs) ? [...t.runs] : [];
        list.push(runRow);
        const updatedAt = record.finishedAt || record.startedAt;
        let status = t.status;
        if (record.status === "running") {
          status = "running";
        } else if (typeof record.taskStatusAfter === "string" && record.taskStatusAfter.length > 0) {
          status = record.taskStatusAfter;
        }
        db.prepare(
          `
          UPDATE tasks SET runs_json = ?, updated_at = ?, status = ?
          WHERE id = ? AND user_id = ?
        `,
        ).run(JSON.stringify(list), updatedAt, status, taskId, userId);
        return /** @type {*} */ (rowToTask(selFull.get(taskId, userId)));
      });
      return run();
    },

    /**
     * @param {string} userId
     * @param {string} taskId
     * @param {string} runId
     * @param {{
     *   finishedAt: string,
     *   status: string,
     *   summary: string,
     *   detail: Record<string, unknown>,
     *   taskStatusAfter?: string,
     * }} record
     */
    async finalizeRun(userId, taskId, runId, record) {
      const run = db.transaction(() => {
        const row = selFull.get(taskId, userId);
        if (!row) {
          return undefined;
        }
        const t = rowToTask(row);
        if (!t?.runs) {
          return undefined;
        }
        const list = [...t.runs];
        const idx = list.findIndex((r) => r.id === runId);
        if (idx < 0) {
          return undefined;
        }
        const prev = list[idx];
        list[idx] = {
          ...prev,
          finishedAt: record.finishedAt,
          status: record.status,
          summary: record.summary,
          detail: record.detail,
        };
        let status = t.status;
        if (typeof record.taskStatusAfter === "string" && record.taskStatusAfter.length > 0) {
          status = record.taskStatusAfter;
        }
        db.prepare(
          `
          UPDATE tasks SET runs_json = ?, updated_at = ?, status = ?
          WHERE id = ? AND user_id = ?
        `,
        ).run(JSON.stringify(list), record.finishedAt, status, taskId, userId);
        return /** @type {*} */ (rowToTask(selFull.get(taskId, userId)));
      });
      return run();
    },

    async statsGlobal() {
      const taskCount = /** @type {{ c: number }} */ (
        db.prepare("SELECT COUNT(*) AS c FROM tasks").get()
      ).c;
      let runCount = 0;
      const stmt = db.prepare(`
        SELECT json_array_length(runs_json) AS n FROM tasks
      `);
      for (const r of stmt.iterate()) {
        runCount += /** @type {{ n: number }} */ (r).n || 0;
      }
      return { taskCount, runCount };
    },

    async close() {
      db.close();
    },
  };
}
