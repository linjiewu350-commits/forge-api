import { ErrorCodes, errorBody } from "@forge/contracts";

/**
 * @param {import("fastify").FastifyInstance} app
 * @param {string} prefix
 * @param {{ applicationStore: ReturnType<import("../services/application-store.js").createApplicationStore> }} options
 */
export async function registerApplications(app, prefix, options) {
  const { applicationStore } = options;

  app.get(
    `${prefix}/applications`,
    {
      preHandler: [app.authenticate],
    },
    async (request) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const items = applicationStore.listByUser(sub.sub);
      return { applications: items };
    },
  );

  app.post(
    `${prefix}/applications`,
    {
      preHandler: [app.authenticate],
      schema: {
        body: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1 },
            description: { type: "string" },
            workflowPhase: { type: "string" },
            requirements: { type: "array" },
          },
        },
      },
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      try {
        const appRecord = applicationStore.create(sub.sub, request.body ?? {});
        return reply.code(201).send({ application: appRecord });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return reply
          .code(400)
          .send(errorBody({ code: ErrorCodes.VALIDATION_ERROR, message: msg }));
      }
    },
  );

  app.post(
    `${prefix}/applications/import`,
    {
      preHandler: [app.authenticate],
      schema: {
        body: {
          type: "object",
          properties: {
            nameSuffix: { type: "string" },
          },
          additionalProperties: true,
        },
      },
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const body = request.body && typeof request.body === "object" ? request.body : {};
      const suffixRaw = Reflect.get(body, "nameSuffix");
      const nameSuffix =
        typeof suffixRaw === "string" && suffixRaw.length > 0 ? suffixRaw : " (导入)";
      /** @type {Record<string, unknown>} */
      const bundle = {};
      for (const k of Object.keys(body)) {
        if (k !== "nameSuffix") {
          bundle[k] = Reflect.get(body, k);
        }
      }
      try {
        const appRecord = applicationStore.importFromBundle(sub.sub, bundle, { nameSuffix });
        return reply.code(201).send({ application: appRecord });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return reply
          .code(400)
          .send(errorBody({ code: ErrorCodes.VALIDATION_ERROR, message: msg }));
      }
    },
  );

  app.get(
    `${prefix}/applications/:id`,
    {
      preHandler: [app.authenticate],
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
      },
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const { id } = /** @type {{ id: string }} */ (request.params);
      const appRecord = applicationStore.get(sub.sub, id);
      if (!appRecord) {
        return reply
          .code(404)
          .send(errorBody({ code: ErrorCodes.NOT_FOUND, message: "application not found" }));
      }
      return { application: appRecord };
    },
  );

  app.get(
    `${prefix}/applications/:id/export`,
    {
      preHandler: [app.authenticate],
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
      },
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const { id } = /** @type {{ id: string }} */ (request.params);
      const bundle = applicationStore.exportBundle(sub.sub, id);
      if (!bundle) {
        return reply
          .code(404)
          .send(errorBody({ code: ErrorCodes.NOT_FOUND, message: "application not found" }));
      }
      return bundle;
    },
  );

  app.patch(
    `${prefix}/applications/:id`,
    {
      preHandler: [app.authenticate],
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
        body: {
          type: "object",
          properties: {
            name: { type: "string" },
            description: { type: "string" },
            workflowPhase: { type: "string" },
            requirements: { type: "array" },
            prdMarkdown: { type: "string" },
            architectureNotes: { type: "string" },
          },
        },
      },
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const { id } = /** @type {{ id: string }} */ (request.params);
      try {
        const appRecord = applicationStore.patch(sub.sub, id, request.body ?? {});
        if (!appRecord) {
          return reply
            .code(404)
            .send(errorBody({ code: ErrorCodes.NOT_FOUND, message: "application not found" }));
        }
        return { application: appRecord };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return reply
          .code(400)
          .send(errorBody({ code: ErrorCodes.VALIDATION_ERROR, message: msg }));
      }
    },
  );

  app.delete(
    `${prefix}/applications/:id`,
    {
      preHandler: [app.authenticate],
      schema: {
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" } },
        },
      },
    },
    async (request, reply) => {
      const sub = /** @type {{ sub: string }} */ (request.user);
      const { id } = /** @type {{ id: string }} */ (request.params);
      const ok = applicationStore.delete(sub.sub, id);
      if (!ok) {
        return reply
          .code(404)
          .send(errorBody({ code: ErrorCodes.NOT_FOUND, message: "application not found" }));
      }
      return reply.code(204).send();
    },
  );
}
