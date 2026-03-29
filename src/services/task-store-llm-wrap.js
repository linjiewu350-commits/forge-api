/**
 * 在已构造的 taskStore 上额外校验需求分析可选 LLM profile（用于测试传入自定义 store 时）。
 * @param {object} taskStore
 * @param {{ isSelectable: (id: string) => boolean }} llmProfileStore
 */
export function attachLlmProfileValidationToTaskStore(taskStore, llmProfileStore) {
  const origCreate = taskStore.create.bind(taskStore);
  return {
    ...taskStore,
    /**
     * @param {string} userId
     * @param {unknown} body
     */
    async create(userId, body) {
      const b = /** @type {Record<string, unknown>} */ (body || {});
      const capabilityId = String(b.capabilityId ?? "content").trim() || "content";
      const kindId = String(b.kindId ?? "generic").trim() || "generic";
      const payload =
        b.payload && typeof b.payload === "object" && !Array.isArray(b.payload)
          ? /** @type {Record<string, unknown>} */ (b.payload)
          : {};
      if (capabilityId === "soon_1" && kindId === "req_analysis") {
        const pid = String(payload.llmProviderId ?? "openai").trim();
        if (!llmProfileStore.isSelectable(pid)) {
          const err = new Error("req_analysis llm profile not found or disabled");
          err.code = "VALIDATION_ERROR";
          throw err;
        }
      }
      return origCreate(userId, body);
    },
  };
}
