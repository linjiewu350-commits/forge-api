import { ErrorCodes, errorBody } from "@forge/contracts";

/**
 * @param {import("fastify").FastifyInstance} app
 * @param {string} prefix
 * @param {{
 *   llmProfileStore: {
 *     listForAdmin: () => unknown[],
 *     getForAdmin: (id: string) => unknown | undefined,
 *     createProfileAdmin: (body: Record<string, unknown>) => unknown,
 *     updateProfileAdmin: (id: string, patch: Record<string, unknown>) => unknown,
 *     deleteProfileAdmin: (id: string) => void,
 *   },
 * }} opts
 */
export async function registerAdminLlmProfiles(app, prefix, opts) {
  const { llmProfileStore } = opts;
  const guard = { preHandler: [app.authenticate, app.requireAdmin] };

  app.get(`${prefix}/admin/llm-profiles`, guard, async () => {
    return { items: llmProfileStore.listForAdmin() };
  });

  app.get(`${prefix}/admin/llm-profiles/:id`, guard, async (request, reply) => {
    /** @type {{ id: string }} */
    const p = /** @type {*} */ (request.params);
    const row = llmProfileStore.getForAdmin(p.id);
    if (!row) {
      return reply.code(404).send(
        errorBody({ code: ErrorCodes.NOT_FOUND, message: "llm profile not found" }),
      );
    }
    return row;
  });

  app.post(`${prefix}/admin/llm-profiles`, guard, async (request, reply) => {
    try {
      const body = /** @type {Record<string, unknown>} */ (request.body ?? {});
      const created = llmProfileStore.createProfileAdmin(
        /** @type {*} */ ({
          id: body.id,
          displayName: body.displayName,
          kind: body.kind,
          baseUrl: body.baseUrl,
          defaultModel: body.defaultModel,
          enabled: body.enabled,
          sortOrder: body.sortOrder,
          apiKey: body.apiKey,
          businessScopes: body.businessScopes,
          userFacingHint: body.userFacingHint,
        }),
      );
      reply.code(201);
      return created;
    } catch (e) {
      return mapStoreError(reply, e);
    }
  });

  app.patch(`${prefix}/admin/llm-profiles/:id`, guard, async (request, reply) => {
    try {
      /** @type {{ id: string }} */
      const p = /** @type {*} */ (request.params);
      const patch = /** @type {Record<string, unknown>} */ (request.body ?? {});
      return llmProfileStore.updateProfileAdmin(p.id, patch);
    } catch (e) {
      return mapStoreError(reply, e);
    }
  });

  app.delete(`${prefix}/admin/llm-profiles/:id`, guard, async (request, reply) => {
    try {
      /** @type {{ id: string }} */
      const p = /** @type {*} */ (request.params);
      llmProfileStore.deleteProfileAdmin(p.id);
      return reply.code(204).send();
    } catch (e) {
      return mapStoreError(reply, e);
    }
  });
}

/**
 * @param {import("fastify").FastifyReply} reply
 * @param {unknown} e
 */
function mapStoreError(reply, e) {
  const err = /** @type {{ code?: string, message?: string }} */ (e);
  if (err.code === "VALIDATION_ERROR") {
    return reply.code(400).send(
      errorBody({ code: ErrorCodes.VALIDATION_ERROR, message: err.message || "validation failed" }),
    );
  }
  if (err.code === "NOT_FOUND") {
    return reply.code(404).send(
      errorBody({ code: ErrorCodes.NOT_FOUND, message: err.message || "not found" }),
    );
  }
  if (err.code === "CONFLICT") {
    return reply.code(409).send(
      errorBody({ code: ErrorCodes.CONFLICT, message: err.message || "conflict" }),
    );
  }
  throw e;
}
