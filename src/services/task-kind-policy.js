/**
 * 任务 kind 与 capability 的允许关系（与 Web taskCatalog 对齐）。
 */

import { REQ_ANALYSIS_INDUSTRY_IDS } from "@forge/contracts";

/**
 * @typedef {{ isValidLlmProfileId?: (id: string) => boolean }} PayloadExtras
 */

const SOON_1_KINDS = new Set(["generic", "req_analysis"]);

/**
 * @param {string} capabilityId
 * @param {string} kindId
 */
export function assertKindAllowedForCapability(capabilityId, kindId) {
  if (capabilityId === "soon_1") {
    if (!SOON_1_KINDS.has(kindId)) {
      const err = new Error("invalid kindId for capability soon_1");
      err.code = "VALIDATION_ERROR";
      throw err;
    }
    return;
  }
  if (capabilityId !== "content" && kindId !== "generic") {
    const err = new Error("only generic kind allowed for placeholder capabilities");
    err.code = "VALIDATION_ERROR";
    throw err;
  }
}

/**
 * 创建任务时的 payload 业务校验（在 kind 已合法之后调用）。
 * @param {string} capabilityId
 * @param {string} kindId
 * @param {Record<string, unknown>} payload
 * @param {PayloadExtras} [extras]
 */
export function assertPayloadShapeForCreate(capabilityId, kindId, payload, extras = {}) {
  if (capabilityId === "soon_1" && kindId === "req_analysis") {
    const text = String(payload?.problemStatement ?? "").trim();
    if (text.length < 8) {
      const err = new Error("req_analysis payload.problemStatement must be at least 8 characters");
      err.code = "VALIDATION_ERROR";
      throw err;
    }
    const ind = String(payload?.industryPresetId ?? "").trim();
    if (!ind || !REQ_ANALYSIS_INDUSTRY_IDS.has(ind)) {
      const err = new Error("req_analysis payload.industryPresetId invalid or missing");
      err.code = "VALIDATION_ERROR";
      throw err;
    }
    if (ind === "other") {
      const o = String(payload?.industryOther ?? "").trim();
      if (o.length < 2) {
        const err = new Error("req_analysis payload.industryOther required when industryPresetId is other");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
    }
    const llm = String(payload?.llmProviderId ?? "openai").trim();
    if (!/^[a-z][a-z0-9_-]{0,62}$/.test(llm)) {
      const err = new Error("req_analysis payload.llmProviderId invalid format");
      err.code = "VALIDATION_ERROR";
      throw err;
    }
    if (extras.isValidLlmProfileId && !extras.isValidLlmProfileId(llm)) {
      const err = new Error("req_analysis llm profile not found or disabled");
      err.code = "VALIDATION_ERROR";
      throw err;
    }
  }
}
