/**
 * 追加 run 时的「进行中」态（随后由 finalize 写入结果）。
 */
export function buildStubRunStartRecord() {
  const now = new Date().toISOString();
  return {
    startedAt: now,
    finishedAt: "",
    status: "running",
    summary: "执行中（占位异步）…",
    detail: {},
  };
}

import { reqAnalysisIndustryLabel } from "@forge/contracts";

/**
 * 占位执行结果（无外部 API）。
 * @param {{
 *   title?: string,
 *   capabilityId: string,
 *   kindId: string,
 *   payload: Record<string, unknown>,
 * }} task
 */
export function buildStubRunRecord(task) {
  const now = new Date().toISOString();
  const { capabilityId, kindId, payload } = task;

  let summary = "占位执行完成";
  /** @type {Record<string, unknown>} */
  let detail = { note: "stub executor — 未调用真实模型" };

  if (capabilityId === "content" && kindId === "copy_variants") {
    const tone = typeof payload?.tone === "string" && payload.tone ? payload.tone : "专业";
    summary = `已生成多版本文案草稿（语气：${tone}，占位）`;
    detail = {
      variants: [
        `【${tone}】要点延展版 — 占位输出 A`,
        `【${tone}】短句社媒版 — 占位输出 B`,
        `【${tone}】标题备选 — 占位输出 C`,
      ],
    };
  } else if (capabilityId === "content" && kindId === "seo_brief") {
    const kw =
      typeof payload?.keywords === "string" && payload.keywords
        ? payload.keywords
        : "（未填关键词）";
    summary = "已生成 SEO 大纲草稿（占位）";
    detail = {
      outline: `围绕「${kw}」的结构化大纲（stub）\n1. 搜索意图\n2. 信息架构\n3. 内链与转化`,
    };
  } else if (capabilityId === "soon_1" && kindId === "req_analysis") {
    const indId = typeof payload?.industryPresetId === "string" ? payload.industryPresetId.trim() : "";
    const indLabel = indId ? reqAnalysisIndustryLabel(indId) : "（未选行业）";
    const other =
      indId === "other" && typeof payload?.industryOther === "string" && payload.industryOther.trim()
        ? payload.industryOther.trim()
        : "";
    const raw =
      typeof payload?.problemStatement === "string" && payload.problemStatement.trim()
        ? payload.problemStatement.trim().slice(0, 120)
        : "（未填需求描述）";
    const llmLine =
      typeof payload?.llmProviderId === "string" && payload.llmProviderId
        ? payload.llmProviderId
        : "—";
    summary = "需求分析报告（占位）：已按模板结构化，接入模型后将自动补缺";
    detail = {
      background: `【行业：${indLabel}${other ? ` — 细分：${other}` : ""} · 线路：${llmLine}】基于录入的初步描述进行的占位分析：「${raw}${raw.length >= 120 ? "…" : ""}」`,
      goals: ["明确要解决的用户问题与业务指标（stub）", "界定范围与交付物（stub）"],
      nonGoals: ["本轮不展开实现细节与排期（stub）"],
      userStories: ["作为用户，我希望…以便…（stub 待补）"],
      acceptanceCriteria: ["关键路径可用；与干系人对齐验收口径（stub）"],
      edgeCases: ["网络异常、权限边界、空数据（stub）"],
      dependencies: ["上下游系统、账号与合规前置（stub）"],
      risks: [{ risk: "需求波动", mitigation: "冻结评审窗口与变更记录（stub）" }],
      openQuestions: ["目标用户优先级？成功指标量化方式？（stub）"],
      assumptions: ["已假设干系人时间在评审周可协调（stub）"],
    };
  }

  return {
    startedAt: now,
    finishedAt: now,
    status: "succeeded",
    summary,
    detail,
    taskStatusAfter: "succeeded",
  };
}
