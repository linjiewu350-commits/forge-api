/**
 * 业务只读集成数据（下拉选项等），与 health 中的快照可并存。
 * @param {import("fastify").FastifyInstance} app
 * @param {string} prefix
 * @param {{ llmProfileStore: { listForIntegrations: (scenario?: string) => unknown[] } }} opts
 */
export async function registerIntegrations(app, prefix, opts) {
  const { llmProfileStore } = opts;

  app.get(`${prefix}/integrations/llm-profiles`, async (request) => {
    const q = /** @type {Record<string, unknown>} */ (request.query ?? {});
    const scenario = typeof q.scenario === "string" ? q.scenario.trim() : "";
    return { items: llmProfileStore.listForIntegrations(scenario || undefined) };
  });
}
