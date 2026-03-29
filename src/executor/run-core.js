/**
 * @param {{
 *   taskStore: {
 *     finalizeRun: (
 *       userId: string,
 *       taskId: string,
 *       runId: string,
 *       record: {
 *         finishedAt: string,
 *         status: string,
 *         summary: string,
 *         detail: Record<string, unknown>,
 *         taskStatusAfter?: string,
 *       },
 *     ) => Promise<unknown | undefined>,
 *   },
 *   userId: string,
 *   taskId: string,
 *   runId: string,
 *   taskSnapshot: {
 *     title: string,
 *     capabilityId: string,
 *     kindId: string,
 *     payload: Record<string, unknown>,
 *   },
 *   runner: { run: (snapshot: object) => Promise<Record<string, unknown>> },
 * }} opts
 */
export async function executeTaskRunCore(opts) {
  const { taskStore, userId, taskId, runId, taskSnapshot, runner } = opts;
  try {
    const result = await runner.run(taskSnapshot);
    await taskStore.finalizeRun(userId, taskId, runId, result);
  } catch (e) {
    console.error("[forge-api] task run failed:", e);
    try {
      await taskStore.finalizeRun(userId, taskId, runId, {
        finishedAt: new Date().toISOString(),
        status: "failed",
        summary: "执行失败",
        detail: { error: String(/** @type {Error} */ (e)?.message ?? e) },
        taskStatusAfter: "failed",
      });
    } catch (e2) {
      console.error("[forge-api] finalizeRun after failure:", e2);
    }
  }
}
