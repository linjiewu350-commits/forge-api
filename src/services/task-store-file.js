import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { decodeTaskCursor, encodeTaskCursor, normalizeListLimit } from "./pagination-cursor.js";
import { assertKindAllowedForCapability, assertPayloadShapeForCreate } from "./task-kind-policy.js";

/** 与 Web 能力目录一致；禁止已下线的「集成」「对账」等 id。 */
export const ALLOWED_CAPABILITIES = new Set([
  "content",
  "soon_1",
  "soon_2",
  "soon_3",
  "soon_4",
]);

/**
 * @param {unknown} raw
 */
export function normalizeTask(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const t = /** @type {Record<string, unknown>} */ (raw);
  const id = typeof t.id === "string" ? t.id : "";
  const title = typeof t.title === "string" ? t.title : "";
  const status = typeof t.status === "string" ? t.status : "open";
  const createdAt = typeof t.createdAt === "string" ? t.createdAt : "";
  const updatedAt = typeof t.updatedAt === "string" ? t.updatedAt : createdAt;
  const capabilityId =
    typeof t.capabilityId === "string" && t.capabilityId ? t.capabilityId : "content";
  const kindId = typeof t.kindId === "string" && t.kindId ? t.kindId : "generic";
  const userId = typeof t.userId === "string" ? t.userId : "";
  let payload = t.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    payload = {};
  }
  let runs = [];
  if (Array.isArray(t.runs)) {
    for (const r of t.runs) {
      const row = normalizeRun(r);
      if (row) {
        runs.push(row);
      }
    }
  }
  return { id, title, status, createdAt, updatedAt, capabilityId, kindId, userId, payload, runs };
}

/**
 * @param {unknown} raw
 */
export function normalizeRun(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = /** @type {Record<string, unknown>} */ (raw);
  const id = typeof r.id === "string" ? r.id : "";
  if (!id) {
    return null;
  }
  let detail = r.detail;
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) {
    detail = {};
  }
  return {
    id,
    startedAt: typeof r.startedAt === "string" ? r.startedAt : "",
    finishedAt: typeof r.finishedAt === "string" ? r.finishedAt : "",
    status: typeof r.status === "string" ? r.status : "succeeded",
    summary: typeof r.summary === "string" ? r.summary : "",
    detail: /** @type {Record<string, unknown>} */ (detail),
  };
}

/**
 * @param {{
 *   filePath: string,
 *   payloadExtras?: { isValidLlmProfileId?: (id: string) => boolean },
 * }} opts
 */
export function createFileTaskStore({ filePath, payloadExtras }) {
  const dir = path.dirname(path.resolve(filePath));
  mkdirSync(dir, { recursive: true });

  let state = loadState(filePath);
  /** @type {Map<string, NonNullable<ReturnType<typeof normalizeTask>>>} */
  const tasks = new Map();

  for (const raw of Object.values(state.tasksById)) {
    const row = normalizeTask(raw);
    if (row && row.id) {
      tasks.set(row.id, row);
    }
  }

  function persist() {
    const payload = {
      seq: state.seq,
      tasksById: Object.fromEntries(tasks),
    };
    const target = path.resolve(filePath);
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(payload, null, 0)}\n`, "utf8");
    renameSync(tmp, target);
  }

  return {
    /**
     * @param {{
     *   userId: string,
     *   capabilityId?: string,
     *   limit?: number,
     *   cursor?: string | null,
     * }} query
     * @returns {Promise<{ tasks: ReturnType<typeof slimTaskForList>[], nextCursor: string | null }>}
     */
    async list(query) {
      const cap = query.capabilityId;
      const limit = normalizeListLimit(query.limit);
      const cur = decodeTaskCursor(query.cursor ?? null);
      let rows = [...tasks.values()]
        .filter((t) => t.userId === query.userId)
        .filter((t) => (typeof cap === "string" && cap.length > 0 ? t.capabilityId === cap : true))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
      if (cur) {
        rows = rows.filter(
          (t) => t.updatedAt < cur.updatedAt || (t.updatedAt === cur.updatedAt && t.id < cur.id),
        );
      }
      const pagePlus = rows.slice(0, limit + 1);
      const hasMore = pagePlus.length > limit;
      const page = hasMore ? pagePlus.slice(0, limit) : pagePlus;
      const nextCursor =
        hasMore && page.length > 0 ? encodeTaskCursor(/** @type {*} */ (page[page.length - 1])) : null;
      return { tasks: page.map(slimTaskForList), nextCursor };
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
      state.seq += 1;
      const id = `tsk_${state.seq}`;
      const now = new Date().toISOString();
      const task = {
        id,
        title,
        status: "open",
        userId,
        createdAt: now,
        updatedAt: now,
        capabilityId,
        kindId,
        payload: /** @type {Record<string, unknown>} */ (payload),
        runs: [],
      };
      tasks.set(id, task);
      persist();
      return task;
    },

    /**
     * @param {string} userId
     * @param {string} taskId
     */
    async get(userId, taskId) {
      const t = tasks.get(taskId);
      if (!t || t.userId !== userId) {
        return undefined;
      }
      return t;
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
      const t = tasks.get(taskId);
      if (!t || t.userId !== userId) {
        return undefined;
      }
      state.seq += 1;
      const runId = `run_${state.seq}`;
      const runRow = {
        id: runId,
        startedAt: record.startedAt,
        finishedAt: record.finishedAt,
        status: record.status,
        summary: record.summary,
        detail: record.detail,
      };
      const list = Array.isArray(t.runs) ? t.runs : [];
      list.push(runRow);
      t.runs = list;
      t.updatedAt = record.finishedAt || record.startedAt;
      if (record.status === "running") {
        t.status = "running";
      } else if (typeof record.taskStatusAfter === "string" && record.taskStatusAfter.length > 0) {
        t.status = record.taskStatusAfter;
      }
      tasks.set(taskId, t);
      persist();
      return t;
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
      const t = tasks.get(taskId);
      if (!t || t.userId !== userId) {
        return undefined;
      }
      const list = Array.isArray(t.runs) ? [...t.runs] : [];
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
      t.runs = list;
      t.updatedAt = record.finishedAt;
      if (typeof record.taskStatusAfter === "string" && record.taskStatusAfter.length > 0) {
        t.status = record.taskStatusAfter;
      }
      tasks.set(taskId, t);
      persist();
      return t;
    },

    /** 全局统计（健康检查 / 可观测） */
    async statsGlobal() {
      let runCount = 0;
      for (const t of tasks.values()) {
        runCount += Array.isArray(t.runs) ? t.runs.length : 0;
      }
      return { taskCount: tasks.size, runCount };
    },

    async close() {},
  };
}

/**
 * 列表接口不返回 runs 正文，仅 runCount，减小 payload。
 * @param {NonNullable<ReturnType<typeof normalizeTask>>} t
 */
export function slimTaskForList(t) {
  const runs = Array.isArray(t.runs) ? t.runs : [];
  const { runs: _drop, ...rest } = t;
  return {
    ...rest,
    runCount: runs.length,
  };
}

function loadState(filePath) {
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) {
    return { seq: 0, tasksById: {} };
  }
  try {
    const raw = readFileSync(resolved, "utf8");
    const data = JSON.parse(raw);
    const seq = typeof data.seq === "number" && data.seq >= 0 ? data.seq : 0;
    const tasksById =
      data.tasksById && typeof data.tasksById === "object" ? data.tasksById : {};
    return { seq, tasksById };
  } catch {
    console.warn("[forge-api] tasks file unreadable, resetting:", resolved);
    return { seq: 0, tasksById: {} };
  }
}
