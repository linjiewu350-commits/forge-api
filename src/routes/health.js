import { API_PREFIX } from "@forge/contracts";

/**
 * @param {import("fastify").FastifyInstance} app
 * @param {string} [prefix]
 * @param {{
 *   queueKind?: string,
 *   embedQueueWorker?: boolean,
 *   getStats?: () => Promise<Record<string, number>>,
 *   production?: Record<string, unknown>,
 *   llmProfiles?: Array<{ id: string, label: string, configured: boolean }>,
 * }} [meta]
 */
export async function registerHealth(app, prefix = API_PREFIX, meta = {}) {
  app.get(`${prefix}/health`, async () => {
    /** @type {Record<string, unknown>} */
    const body = {
      status: "ok",
      service: "forge-api",
      executor: String(process.env.FORGE_OPENAI_API_KEY || "").trim() ? "openai" : "stub",
      queue: meta.queueKind ?? "inline",
    };
    if (meta.embedQueueWorker !== undefined) {
      body.embedQueueWorker = meta.embedQueueWorker;
    }
    if (typeof meta.getStats === "function") {
      try {
        body.stats = await meta.getStats();
      } catch {
        body.stats = null;
      }
    }
    if (meta.production && typeof meta.production === "object") {
      body.production = meta.production;
    }
    if (Array.isArray(meta.llmProfiles)) {
      body.llmProfiles = meta.llmProfiles;
    }
    return body;
  });
}
