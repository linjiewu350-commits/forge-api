/**
 * @param {{ listForIntegrations: (scenario?: string) => unknown[] }} llmStore
 */
export function getLlmProfilesForHealth(llmStore) {
  return llmStore.listForIntegrations(undefined);
}
