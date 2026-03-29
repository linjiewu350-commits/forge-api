import { executeTaskRunCore } from "./run-core.js";

/**
 * 无 Redis 时的进程内调度。
 */
export function scheduleTaskRun(opts) {
  const { taskStore, userId, taskId, runId, taskSnapshot, runner } = opts;
  const delayMs = runner.getDelayMsBeforeExecute(taskSnapshot);
  const runJob = () => void executeTaskRunCore({ taskStore, userId, taskId, runId, taskSnapshot, runner });
  if (delayMs <= 0) {
    setImmediate(runJob);
  } else {
    setTimeout(runJob, delayMs);
  }
}
