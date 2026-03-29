/** 占位 Stub 执行完成前的延迟（毫秒）；OpenAI 模式不使用此延迟。 */
export function stubRunDelayMs() {
  const n = Number(process.env.FORGE_STUB_RUN_DELAY_MS);
  return Number.isFinite(n) && n >= 0 ? n : 900;
}
