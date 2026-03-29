import { appendFileSync } from "node:fs";

/**
 * @param {{ filePath?: string | null }} opts
 */
export function createAuditLog(opts) {
  const filePath = opts.filePath?.trim() || null;
  if (!filePath) {
    return { log: () => {} };
  }
  return {
    /**
     * @param {Record<string, unknown>} record
     */
    log(record) {
      const line = JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n";
      try {
        appendFileSync(filePath, line);
      } catch (e) {
        console.error("[forge-api] audit log failed:", e);
      }
    },
  };
}
