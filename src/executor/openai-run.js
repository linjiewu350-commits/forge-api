/**
 * OpenAI 兼容 Chat Completions（/v1/chat/completions）。
 * 主线路：FORGE_OPENAI_*；备选：FORGE_LLM_B_*（与需求分析 payload.llmProviderId 对齐）。
 * SECURITY: 密钥仅从服务端环境读取，勿提交仓库。
 */

/**
 * @param {string} profile `openai` | `openai_b`
 */
export function getOpenAiCompatConfig(profile) {
  if (profile === "openai_b") {
    const apiKey = String(process.env.FORGE_LLM_B_API_KEY || "").trim();
    const base = String(process.env.FORGE_LLM_B_BASE_URL || "https://api.openai.com").replace(
      /\/$/,
      "",
    );
    const model = String(process.env.FORGE_LLM_B_MODEL || "gpt-4o-mini").trim() || "gpt-4o-mini";
    return { apiKey, base, model };
  }
  const apiKey = String(process.env.FORGE_OPENAI_API_KEY || "").trim();
  const base = String(process.env.FORGE_OPENAI_BASE_URL || "https://api.openai.com").replace(
    /\/$/,
    "",
  );
  const model = String(process.env.FORGE_OPENAI_MODEL || "gpt-4o-mini").trim() || "gpt-4o-mini";
  return { apiKey, base, model };
}

/**
 * @param {{
 *   title: string,
 *   capabilityId: string,
 *   kindId: string,
 *   payload: Record<string, unknown>,
 * }} task
 */
function buildSystemPrompt(task) {
  if (task.capabilityId === "soon_1" && task.kindId === "req_analysis") {
    return [
      "你是资深产品经理与需求分析师，擅长把口语化需求拆成可评审、可验收的结构化说明。",
      "输出必须且仅为一个 JSON 对象，键名用英文、值用中文业务表述；不要 markdown 围栏、不要多余解释。",
      "对信息不足处用 openQuestions 列出，不要用占位词敷衍；assumptions 仅写合理缺省假设。",
    ].join("");
  }
  return "你是 Forge 工作台的内容助手。严格遵守用户要求的输出格式，勿添加多余解释。";
}

/**
 * @param {{
 *   title: string,
 *   capabilityId: string,
 *   kindId: string,
 *   payload: Record<string, unknown>,
 * }} task
 */
function buildUserPrompt(task) {
  const { title, capabilityId, kindId, payload } = task;
  if (capabilityId === "soon_1" && kindId === "req_analysis") {
    return [
      `任务标题：${title}`,
      `用户已填写（JSON）：${JSON.stringify(payload)}`,
      "请输出需求分析报告，一个 JSON 对象，字段与类型必须齐全：",
      '{"background":"string 含业务上下文的一段话",',
      '"goals":["string"],"nonGoals":["string"],"userStories":["As a … I want … so that … 风格，中文即可"],',
      '"acceptanceCriteria":["可测试的验收点"],"edgeCases":["边界与异常场景"],',
      '"dependencies":["对人、系统、数据、合规的依赖"],',
      '"risks":[{"risk":"string","mitigation":"string"}],',
      '"openQuestions":["尚待干系人确认的问题"],"assumptions":["你已采纳的显式假设"]}',
      "若用户描述过短，仍在 openQuestions 中追问，并在 assumptions 中写明推断依据。",
      "background 首句须体现行业语境（见 payload.industryPresetId / industryOther），避免泛泛而谈。",
    ].join("\n");
  }
  if (capabilityId === "content" && kindId === "copy_variants") {
    return [
      `任务标题：${title}`,
      `用户输入（JSON）：${JSON.stringify(payload)}`,
      "请生成 3 条不同风格的短营销文案。",
      '只输出一个 JSON 对象，格式严格为：{"variants":["文案1","文案2","文案3"]}，不要 markdown 围栏。',
    ].join("\n");
  }
  if (capabilityId === "content" && kindId === "seo_brief") {
    return [
      `任务标题：${title}`,
      `用户输入（JSON）：${JSON.stringify(payload)}`,
      "请输出 SEO 内容大纲（多段文字）。",
      '只输出一个 JSON 对象：{"outline":"……"}，outline 为多行字符串，不要 markdown 围栏。',
    ].join("\n");
  }
  return [
    `任务标题：${title}`,
    `能力：${capabilityId}，类型：${kindId}`,
    `数据（JSON）：${JSON.stringify(payload)}`,
    '请给出简短结论。尽量输出 JSON：{"note":"你的结论"}；若不行则纯文本一段。',
  ].join("\n");
}

/**
 * @param {{
 *   title: string,
 *   capabilityId: string,
 *   kindId: string,
 *   payload: Record<string, unknown>,
 * }} task
 * @param {string} rawText
 */
function parseModelOutput(task, rawText) {
  const now = new Date().toISOString();
  const trimmed = rawText.trim();
  let summary = "模型已返回结果";
  /** @type {Record<string, unknown>} */
  let detail = { raw: trimmed.slice(0, 8000) };

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      detail = /** @type {Record<string, unknown>} */ (parsed);
      if (task.capabilityId === "soon_1" && task.kindId === "req_analysis") {
        const g = parsed.goals;
        summary = Array.isArray(g) && typeof g[0] === "string" ? g[0].slice(0, 200) : "需求分析报告（模型）";
      } else if (task.capabilityId === "content" && task.kindId === "copy_variants") {
        summary = "已生成多版本文案（模型）";
      } else if (task.capabilityId === "content" && task.kindId === "seo_brief") {
        summary = "已生成 SEO 大纲（模型）";
      } else if (typeof parsed.note === "string") {
        summary = parsed.note.slice(0, 200);
      }
    }
  } catch {
    summary = trimmed.slice(0, 200) + (trimmed.length > 200 ? "…" : "");
  }

  return {
    finishedAt: now,
    status: "succeeded",
    summary,
    detail,
    taskStatusAfter: "succeeded",
  };
}

/**
 * @param {{
 *   title: string,
 *   capabilityId: string,
 *   kindId: string,
 *   payload: Record<string, unknown>,
 * }} taskSnapshot
 * @param {string | { apiKey: string, baseUrl: string, model: string }} [credentialsOrProfile]
 */
export async function completeWithOpenAI(taskSnapshot, credentialsOrProfile = "openai") {
  let apiKey;
  let base;
  let model;
  if (
    credentialsOrProfile &&
    typeof credentialsOrProfile === "object" &&
    "apiKey" in credentialsOrProfile
  ) {
    const c = /** @type {{ apiKey: string, baseUrl: string, model: string }} */ (credentialsOrProfile);
    apiKey = c.apiKey;
    base = String(c.baseUrl || "https://api.openai.com").replace(/\/$/, "");
    model = String(c.model || "gpt-4o-mini").trim() || "gpt-4o-mini";
  } else {
    const c = getOpenAiCompatConfig(String(credentialsOrProfile || "openai"));
    apiKey = c.apiKey;
    base = c.base;
    model = c.model;
  }
  if (!apiKey) {
    throw new Error("LLM API key missing");
  }
  const userPrompt = buildUserPrompt(taskSnapshot);

  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), 120_000);
  let res;
  try {
    res = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: buildSystemPrompt(taskSnapshot) },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.6,
      }),
      signal: ac.signal,
    });
  } finally {
    clearTimeout(to);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  /** @type {{ choices?: { message?: { content?: string } }[] }} */
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content ?? "";
  if (!text.trim()) {
    throw new Error("empty model response");
  }
  return parseModelOutput(taskSnapshot, text);
}
