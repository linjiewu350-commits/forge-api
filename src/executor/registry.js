/**
 * 执行策略注册表：`capabilityId:kindId` → 是否允许走 LLM（有 Key 时）。
 * 使用 `registerExecutionOverride` 可在启动脚本中扩展；解析顺序：精确键 → `cap:*` → `*:*` → 内置默认。
 * 运行时请用 `resolveExecution(snapshot)`（含 payload，以支持需求分析线路选择）。
 */

/** @type {Map<string, { backend: "openai_capable" | "stub_only" }>} */
const overrides = new Map();

/**
 * @param {string} capabilityId use `*` 表示该能力下任意 kind（次于精确匹配）
 * @param {string} kindId
 * @param {{ backend: "openai_capable" | "stub_only" }} def
 */
export function registerExecutionOverride(capabilityId, kindId, def) {
  overrides.set(`${capabilityId}:${kindId}`, def);
}

/**
 * @param {{
 *   capabilityId: string,
 *   kindId: string,
 *   payload?: Record<string, unknown>,
 * }} snapshot
 * @returns {{ backend: "openai_capable" | "stub_only", profile: string }}
 */
export function resolveExecution(snapshot) {
  const { capabilityId, kindId } = snapshot;
  const payload =
    snapshot.payload && typeof snapshot.payload === "object" && !Array.isArray(snapshot.payload)
      ? snapshot.payload
      : {};

  const keys = [`${capabilityId}:${kindId}`, `${capabilityId}:*`, `*:*`];
  for (const k of keys) {
    if (overrides.has(k)) {
      const o = /** @type {{ backend: "openai_capable" | "stub_only" }} */ (overrides.get(k));
      return { backend: o.backend, profile: "openai" };
    }
  }

  if (
    capabilityId === "content" &&
    (kindId === "copy_variants" || kindId === "seo_brief")
  ) {
    return { backend: "openai_capable", profile: "openai" };
  }

  return { backend: "stub_only", profile: "stub" };
}

/**
 * @param {string} capabilityId
 * @param {string} kindId
 * @deprecated 请优先使用 resolveExecution；此函数忽略 payload，仅用于兼容旧调用。
 */
export function resolveStrategy(capabilityId, kindId) {
  const { backend } = resolveExecution({ capabilityId, kindId, payload: {} });
  return { backend };
}
