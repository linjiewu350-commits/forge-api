import { ErrorCodes, errorBody } from "@forge/contracts";
import { buildStubRunStartRecord } from "../executor/index.js";
import { normalizeListLimit } from "../services/pagination-cursor.js";

/**
 * @param {import("fastify").FastifyInstance} app
 * @param {string} prefix
 * @param {{ taskStore: {
 *   list: (q: {
 *     userId: string,
 *     capabilityId?: string,
 *     limit?: number,
 *     cursor?: string | null,
 *   }) => Promise<{ tasks: unknown[], nextCursor?: string | null }>,
 *   create: (userId: string, body: unknown) => Promise<unknown>,
 *   get: (userId: string, id: string) => Promise<unknown | undefined>,
 *   addRun: (userId: string, id: string, record: unknown) => Promise<unknown | undefined>,
 *   finalizeRun: (userId: string, id: string, runId: string, record: unknown) => Promise<unknown | undefined>,
 * }, taskRunner: { run: (snapshot: object) => Promise<Record<string, unknown>> },
 * runQueue: { enqueue: (p: object) => Promise<void> },
 * idempotency: {
 *   get: (u: string, t: string, k: string) => Promise<{ runId: string } | undefined>,
 *   set: (u: string, t: string, k: string, r: string) => Promise<void>,
 * },
 * taskCreateIdempotency: {
 *   get: (u: string, k: string) => Promise<{ taskId: string } | undefined>,
 *   set: (u: string, k: string, taskId: string) => Promise<void>,
 * },
 * runQuota?: { tryConsume: (userId: string) => Promise<{ ok: boolean }>, refund: (userId: string) => Promise<void> },
 * auditLog?: { log: (r: Record<string, unknown>) => void },
 * }} options
 */
export async function registerTasks(app, prefix, options) {
  const { taskStore, taskRunner, runQueue, idempotency, taskCreateIdempotency, runQuota, auditLog } =
    options;

  app.get(
    `${prefix}/tasks`,
    {
      preHandler: [app.authenticate],
      schema: {
        querystring: {
          type: "object",
          properties: {
            capabilityId: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 100 },
            cursor: { type: "string" },
          },
        },
      },
    },
    async (request) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const cap = request.query?.capabilityId;
      const capabilityId = typeof cap === "string" && cap.length > 0 ? cap : undefined;
      const limRaw = request.query?.limit;
      const limit = normalizeListLimit(
        limRaw !== undefined && limRaw !== null ? Number(limRaw) : undefined,
      );
      const cursor =
        typeof request.query?.cursor === "string" && request.query.cursor.length > 0
          ? request.query.cursor
          : undefined;
      return taskStore.list({ userId: sub.sub, capabilityId, limit, cursor });
    },
  );

  app.post(
    `${prefix}/tasks`,
    {
      preHandler: [app.authenticate],
      schema: {
        body: {
          type: "object",
          required: ["title"],
          properties: {
            title: { type: "string", minLength: 1 },
            capabilityId: { type: "string" },
            kindId: { type: "string" },
            payload: { type: "object" },
          },
        },
      },
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const rawCreateIdem = request.headers["idempotency-key"];
      const createIdemKey =
        typeof rawCreateIdem === "string" && rawCreateIdem.trim().length > 0
          ? rawCreateIdem.trim().slice(0, 200)
          : null;
      if (createIdemKey) {
        const prev = await taskCreateIdempotency.get(sub.sub, createIdemKey);
        if (prev?.taskId) {
          const existing = await taskStore.get(sub.sub, prev.taskId);
          if (existing) {
            reply.code(200);
            return { task: existing, idempotentReplay: true };
          }
        }
      }
      try {
        const task = await taskStore.create(sub.sub, request.body);
        if (createIdemKey) {
          await taskCreateIdempotency.set(sub.sub, createIdemKey, task.id);
        }
        auditLog?.log({
          action: "task.create",
          userId: sub.sub,
          taskId: task.id,
        });
        reply.code(201);
        return { task };
      } catch (e) {
        const err = /** @type {{ code?: string, message?: string }} */ (e);
        if (err.code === "VALIDATION_ERROR") {
          return reply.code(400).send(
            errorBody({
              code: ErrorCodes.VALIDATION_ERROR,
              message: err.message || "validation failed",
            }),
          );
        }
        throw e;
      }
    },
  );

  app.get(
    `${prefix}/tasks/:id`,
    {
      preHandler: [app.authenticate],
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const { id } = request.params;
      const task = await taskStore.get(sub.sub, id);
      if (!task) {
        return reply.code(404).send(
          errorBody({
            code: ErrorCodes.NOT_FOUND,
            message: "task not found",
          }),
        );
      }
      return { task };
    },
  );

  app.post(
    `${prefix}/tasks/:id/run`,
    {
      preHandler: [app.authenticate],
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const { id } = request.params;
      const existing = await taskStore.get(sub.sub, id);
      if (!existing) {
        return reply.code(404).send(
          errorBody({
            code: ErrorCodes.NOT_FOUND,
            message: "task not found",
          }),
        );
      }

      const rawIdem = request.headers["idempotency-key"];
      const idemKey =
        typeof rawIdem === "string" && rawIdem.trim().length > 0
          ? rawIdem.trim().slice(0, 200)
          : null;
      if (idemKey) {
        const prev = await idempotency.get(sub.sub, id, idemKey);
        if (prev?.runId) {
          const t = await taskStore.get(sub.sub, id);
          const matched = t?.runs?.some((r) => r.id === prev.runId);
          if (t && matched) {
            return { task: t, idempotentReplay: true };
          }
        }
      }

      const runs = Array.isArray(existing.runs) ? existing.runs : [];
      const last = runs[runs.length - 1];
      if (last && last.status === "running") {
        return reply.code(409).send(
          errorBody({
            code: ErrorCodes.CONFLICT,
            message: "已有进行中的运行，请稍后再试",
          }),
        );
      }
      const quota = await runQuota?.tryConsume(sub.sub);
      if (quota && !quota.ok) {
        return reply.code(429).send(
          errorBody({
            code: ErrorCodes.QUOTA_EXCEEDED,
            message: "已达到今日运行次数上限",
          }),
        );
      }
      const start = buildStubRunStartRecord();
      const task = await taskStore.addRun(sub.sub, id, start);
      if (!task) {
        await runQuota?.refund(sub.sub);
        return reply.code(404).send(
          errorBody({
            code: ErrorCodes.NOT_FOUND,
            message: "task not found",
          }),
        );
      }
      const newRuns = Array.isArray(task.runs) ? task.runs : [];
      const runId = newRuns[newRuns.length - 1]?.id;
      if (typeof runId === "string" && runId.length > 0) {
        if (idemKey) {
          await idempotency.set(sub.sub, id, idemKey, runId);
        }
        try {
          await runQueue.enqueue({
            userId: sub.sub,
            taskId: id,
            runId,
            taskSnapshot: {
              title: typeof existing.title === "string" ? existing.title : "",
              capabilityId: existing.capabilityId,
              kindId: existing.kindId,
              payload:
                existing.payload && typeof existing.payload === "object" && !Array.isArray(existing.payload)
                  ? /** @type {Record<string, unknown>} */ (existing.payload)
                  : {},
            },
          });
          auditLog?.log({
            action: "task.run",
            userId: sub.sub,
            taskId: id,
            runId,
          });
        } catch (e) {
          await runQuota?.refund(sub.sub);
          throw e;
        }
      } else {
        await runQuota?.refund(sub.sub);
      }
      return { task };
    },
  );
}
