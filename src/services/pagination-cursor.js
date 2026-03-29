/**
 * @param {{ updatedAt: string, id: string }} task
 */
export function encodeTaskCursor(task) {
  return Buffer.from(JSON.stringify({ u: task.updatedAt, i: task.id }), "utf8").toString("base64url");
}

/**
 * @param {string | undefined | null} cursor
 * @returns {{ updatedAt: string, id: string } | null}
 */
export function decodeTaskCursor(cursor) {
  if (!cursor || typeof cursor !== "string") {
    return null;
  }
  try {
    const j = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof j.u === "string" && typeof j.i === "string") {
      return { updatedAt: j.u, id: j.i };
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * @param {number} [limit]
 */
export function normalizeListLimit(limit) {
  const n = typeof limit === "number" && Number.isFinite(limit) ? Math.floor(limit) : 50;
  return Math.min(100, Math.max(1, n));
}
