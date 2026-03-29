import { completeWithOpenAI, getOpenAiCompatConfig } from "./openai-run.js";
import { resolveExecution } from "./registry.js";
import { stubRunDelayMs } from "./delay.js";
import { buildStubRunRecord } from "./stub-results.js";

function pickFinalize(r) {
  return {
    finishedAt: r.finishedAt,
    status: r.status,
    summary: r.summary,
    detail: r.detail,
    taskStatusAfter: r.taskStatusAfter,
  };
}

/**
 * @param {{
 *   llmProfileStore?: {
 *     resolveReqAnalysis: (s: object) => {
 *       mode: string,
 *       credentials?: { apiKey: string, baseUrl: string, model: string },
 *       missingKey?: boolean,
 *     },
 *   },
 * }} [options]
 */
export function createTaskRunner(options = {}) {
  const llm = options.llmProfileStore;

  /**
   * @param {{ capabilityId: string, kindId: string, payload?: Record<string, unknown> }} snapshot
   */
  function resolveCombined(snapshot) {
    if (llm) {
      const ra = llm.resolveReqAnalysis(snapshot);
      if (ra.mode !== "registry") {
        if (ra.mode === "stub") {
          return { backend: "stub_only" };
        }
        if (ra.mode === "openai") {
          if (ra.missingKey) {
            return {
              backend: "openai_capable",
              credentials: null,
              reqAnalysisExplicit:
                String(snapshot.payload?.llmProviderId ?? "").trim() !== "stub",
            };
          }
          if (ra.credentials?.apiKey) {
            return { backend: "openai_capable", credentials: ra.credentials };
          }
          return {
            backend: "openai_capable",
            credentials: null,
            reqAnalysisExplicit: true,
          };
        }
      }
    }

    const exec = resolveExecution(snapshot);
    if (exec.backend === "openai_capable") {
      const creds = getOpenAiCompatConfig(exec.profile);
      return {
        backend: "openai_capable",
        credentials: creds.apiKey
          ? { apiKey: creds.apiKey, baseUrl: creds.base, model: creds.model }
          : null,
        legacyEnvFallback: true,
      };
    }
    return { backend: "stub_only" };
  }

  return {
    /** @param {{ capabilityId: string, kindId: string, payload?: Record<string, unknown> }} snapshot */
    getDelayMsBeforeExecute(snapshot) {
      const r = resolveCombined(snapshot);
      if (r.backend === "openai_capable" && r.credentials?.apiKey) {
        return 0;
      }
      return stubRunDelayMs();
    },

    /** @param {{ capabilityId: string, kindId: string, payload?: Record<string, unknown> }} snapshot */
    willUseExternalLlm(snapshot) {
      const r = resolveCombined(snapshot);
      return r.backend === "openai_capable" && Boolean(r.credentials?.apiKey);
    },

    get mode() {
      const has = Boolean(String(process.env.FORGE_OPENAI_API_KEY || "").trim());
      return has ? "openai" : "stub";
    },

    /**
     * @param {{
     *   title: string,
     *   capabilityId: string,
     *   kindId: string,
     *   payload: Record<string, unknown>,
     * }} snapshot
     */
    async run(snapshot) {
      const r = resolveCombined(snapshot);
      if (r.backend === "stub_only") {
        return pickFinalize(buildStubRunRecord(snapshot));
      }
      if (r.backend === "openai_capable") {
        if (!r.credentials?.apiKey) {
          if (/** @type {{ reqAnalysisExplicit?: boolean }} */ (r).reqAnalysisExplicit) {
            throw new Error(
              "所选 LLM 线路未配置可用密钥（管理后台写入需配置 FORGE_PLATFORM_ENCRYPTION_KEY；内置 id 为 openai/openai_b 时可使用 FORGE_OPENAI_* / FORGE_LLM_B_* 环境变量回退）",
            );
          }
          return pickFinalize(buildStubRunRecord(snapshot));
        }
        return completeWithOpenAI(snapshot, r.credentials);
      }
      return pickFinalize(buildStubRunRecord(snapshot));
    },
  };
}
