import Database from "better-sqlite3";
import path from "node:path";
import { decryptApiKeySecret, encryptApiKeySecret } from "./crypto-secret.js";

/**
 * @typedef {{
 *   id: string,
 *   displayName: string,
 *   kind: "stub" | "openai_compat",
 *   baseUrl: string | null,
 *   defaultModel: string | null,
 *   enabled: boolean,
 *   sortOrder: number,
 *   hasStoredSecret: boolean,
 *   businessScopes: string[],
 *   userFacingHint: string | null,
 *   createdAt: string,
 *   updatedAt: string,
 * }} LlmProfilePublic
 */

/**
 * @param {import("better-sqlite3").Database} db
 */
function migrateLlmProfilesColumns(db) {
  const cols = db.prepare("PRAGMA table_info(llm_profiles)").all();
  const names = new Set(cols.map((/** @type {{ name: string }} */ c) => c.name));
  if (!names.has("business_scopes")) {
    db.exec(
      `ALTER TABLE llm_profiles ADD COLUMN business_scopes TEXT NOT NULL DEFAULT '["*"]'`,
    );
  }
  if (!names.has("user_facing_hint")) {
    db.exec(`ALTER TABLE llm_profiles ADD COLUMN user_facing_hint TEXT`);
  }
}

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseBusinessScopesFromRow(raw) {
  if (raw == null || raw === "") {
    return ["*"];
  }
  try {
    const a = JSON.parse(String(raw));
    if (!Array.isArray(a)) {
      return ["*"];
    }
    const out = [...new Set(a.map((x) => String(x).trim()).filter(Boolean))];
    return out.length ? out : ["*"];
  } catch {
    return ["*"];
  }
}

/**
 * @param {unknown} input
 * @returns {string} JSON string for DB
 */
function normalizeBusinessScopesForDb(input) {
  /** @type {string[]} */
  let arr = [];
  if (Array.isArray(input)) {
    arr = input.map((x) => String(x).trim()).filter(Boolean);
  } else if (input !== undefined && input !== null && String(input).trim()) {
    try {
      const p = JSON.parse(String(input));
      arr = Array.isArray(p) ? p.map((x) => String(x).trim()).filter(Boolean) : [];
    } catch {
      arr = String(input)
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  if (arr.length === 0) {
    return JSON.stringify(["req_analysis"]);
  }
  if (arr.includes("*")) {
    return JSON.stringify(["*"]);
  }
  return JSON.stringify([...new Set(arr)]);
}

/**
 * @param {string[]} scopes
 * @param {string | undefined} scenario
 */
function rowMatchesScenario(scopes, scenario) {
  const s = String(scenario ?? "").trim();
  if (!s) {
    return true;
  }
  if (scopes.includes("*")) {
    return true;
  }
  return scopes.includes(s);
}

/**
 * @param {{ filePath: string }} opts
 */
export function createLlmProfileStore(opts) {
  const filePath = path.resolve(opts.filePath);
  const db = new Database(filePath);
  db.pragma("journal_mode = WAL");

  db.exec(`
    CREATE TABLE IF NOT EXISTS llm_profiles (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('stub', 'openai_compat')),
      base_url TEXT,
      default_model TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      api_key_enc TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_llm_profiles_list ON llm_profiles (enabled, sort_order, id);
  `);

  migrateLlmProfilesColumns(db);

  const now = new Date().toISOString();
  const cnt = /** @type {{ c: number }} */ (db.prepare("SELECT COUNT(*) AS c FROM llm_profiles").get());
  if (cnt.c === 0) {
    const ins = db.prepare(`
      INSERT INTO llm_profiles (
        id, display_name, kind, base_url, default_model, enabled, sort_order, api_key_enc,
        business_scopes, user_facing_hint, created_at, updated_at
      )
      VALUES (@id, @display_name, @kind, @base_url, @default_model, @enabled, @sort_order, @api_key_enc,
        @business_scopes, @user_facing_hint, @created_at, @updated_at)
    `);
    ins.run({
      id: "stub",
      display_name: "模板输出（无外部 API）",
      kind: "stub",
      base_url: null,
      default_model: null,
      enabled: 1,
      sort_order: 0,
      api_key_enc: null,
      business_scopes: JSON.stringify(["req_analysis"]),
      user_facing_hint: "不调用外部大模型，适合演示、脱网或不想让文案出域的场景。",
      created_at: now,
      updated_at: now,
    });
    ins.run({
      id: "openai",
      display_name: "主线路（OpenAI 兼容）",
      kind: "openai_compat",
      base_url: "https://api.openai.com",
      default_model: "gpt-4o-mini",
      enabled: 1,
      sort_order: 10,
      api_key_enc: null,
      business_scopes: JSON.stringify(["req_analysis"]),
      user_facing_hint: "用于正式需求分析；密钥可在本后台配置，也可回退环境变量 FORGE_OPENAI_*。",
      created_at: now,
      updated_at: now,
    });
    ins.run({
      id: "openai_b",
      display_name: "备选线路（OpenAI 兼容）",
      kind: "openai_compat",
      base_url: "https://api.openai.com",
      default_model: "gpt-4o-mini",
      enabled: 1,
      sort_order: 20,
      api_key_enc: null,
      business_scopes: JSON.stringify(["req_analysis"]),
      user_facing_hint: "第二路 OpenAI 兼容端点；对应环境变量 FORGE_LLM_B_*。",
      created_at: now,
      updated_at: now,
    });
  }

  const selRow = db.prepare("SELECT * FROM llm_profiles WHERE id = ?");
  const selEnabled = db.prepare("SELECT * FROM llm_profiles WHERE id = ? AND enabled = 1");

  /**
   * @param {import("better-sqlite3").StatementRunResult & { changes: number }} r
   */
  function assertRow(id, r) {
    if (!r.changes) {
      const err = new Error("llm profile not found");
      err.code = "NOT_FOUND";
      throw err;
    }
  }

  function envFallbackCreds(profileId) {
    if (profileId === "openai") {
      const apiKey = String(process.env.FORGE_OPENAI_API_KEY || "").trim();
      const base = String(process.env.FORGE_OPENAI_BASE_URL || "https://api.openai.com").replace(/\/$/, "");
      const model =
        String(process.env.FORGE_OPENAI_MODEL || "gpt-4o-mini").trim() || "gpt-4o-mini";
      return apiKey ? { apiKey, baseUrl: base, model } : null;
    }
    if (profileId === "openai_b") {
      const apiKey = String(process.env.FORGE_LLM_B_API_KEY || "").trim();
      const base = String(process.env.FORGE_LLM_B_BASE_URL || "https://api.openai.com").replace(/\/$/, "");
      const model =
        String(process.env.FORGE_LLM_B_MODEL || "gpt-4o-mini").trim() || "gpt-4o-mini";
      return apiKey ? { apiKey, baseUrl: base, model } : null;
    }
    return null;
  }

  function resolveCredentialsForRow(/** @type {Record<string, unknown>} */ row) {
    const id = String(row.id);
    if (row.kind === "stub") {
      return null;
    }
    const enc = row.api_key_enc ? String(row.api_key_enc) : "";
    if (enc) {
      const apiKey = decryptApiKeySecret(enc);
      if (apiKey) {
        const base = String(row.base_url || "https://api.openai.com").replace(/\/$/, "");
        const model = String(row.default_model || "gpt-4o-mini").trim() || "gpt-4o-mini";
        return { apiKey, baseUrl: base, model };
      }
    }
    return envFallbackCreds(id);
  }

  function rowConfigured(/** @type {Record<string, unknown>} */ row) {
    if (row.kind === "stub") {
      return true;
    }
    return resolveCredentialsForRow(row) !== null;
  }

  function rowToPublic(/** @type {Record<string, unknown>} */ row) {
    const enc = row.api_key_enc ? String(row.api_key_enc) : "";
    const scopes = parseBusinessScopesFromRow(row.business_scopes);
    return {
      id: String(row.id),
      displayName: String(row.display_name),
      kind: /** @type {"stub" | "openai_compat"} */ (row.kind),
      baseUrl: row.base_url ? String(row.base_url) : null,
      defaultModel: row.default_model ? String(row.default_model) : null,
      enabled: Boolean(row.enabled),
      sortOrder: Number(row.sort_order) || 0,
      hasStoredSecret: enc.length > 0,
      configured: rowConfigured(row),
      businessScopes: scopes,
      userFacingHint: row.user_facing_hint ? String(row.user_facing_hint) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  return {
    db,

    /** @param {string} profileId */
    isSelectable(profileId) {
      const id = String(profileId || "").trim();
      if (!id) {
        return false;
      }
      const row = /** @type {Record<string, unknown> | undefined} */ (selEnabled.get(id));
      return Boolean(row);
    },

    /**
     * @param {string | undefined} scenario 与 `LLM_INTEGRATION_SCENARIO` 等对齐；空则返回全部启用项（兼容旧客户端 / health）
     */
    listForIntegrations(scenario) {
      const rows = /** @type {Record<string, unknown>[]} */ (
        db.prepare("SELECT * FROM llm_profiles WHERE enabled = 1 ORDER BY sort_order ASC, id ASC").all()
      );
      return rows
        .filter((r) => rowMatchesScenario(parseBusinessScopesFromRow(r.business_scopes), scenario))
        .map((r) => ({
          id: String(r.id),
          label: String(r.display_name),
          kind: r.kind,
          configured: rowConfigured(r),
          hint: r.user_facing_hint ? String(r.user_facing_hint) : null,
          scenario: String(scenario ?? "").trim() || null,
        }));
    },

    listForAdmin() {
      const rows = /** @type {Record<string, unknown>[]} */ (
        db.prepare("SELECT * FROM llm_profiles ORDER BY sort_order ASC, id ASC").all()
      );
      return rows.map((r) => rowToPublic(r));
    },

    /** @param {string} id */
    getForAdmin(id) {
      const row = /** @type {Record<string, unknown> | undefined} */ (selRow.get(id));
      if (!row) {
        return undefined;
      }
      return rowToPublic(row);
    },

    /**
     * 需求分析运行解析：返回 stub | openai 凭据 | 缺 Key（显式线路）
     * @param {{ capabilityId: string, kindId: string, payload?: Record<string, unknown> }} snapshot
     * @returns {{ mode: "registry" } | { mode: "stub" } | { mode: "openai", credentials: { apiKey: string, baseUrl: string, model: string } } | { mode: "openai", missingKey: true, profileId: string }}
     */
    resolveReqAnalysis(snapshot) {
      if (snapshot.capabilityId !== "soon_1" || snapshot.kindId !== "req_analysis") {
        return { mode: "registry" };
      }
      const payload =
        snapshot.payload && typeof snapshot.payload === "object" && !Array.isArray(snapshot.payload)
          ? snapshot.payload
          : {};
      const profileId = String(payload.llmProviderId ?? "openai").trim();
      const row = /** @type {Record<string, unknown> | undefined} */ (selEnabled.get(profileId));
      if (!row) {
        return { mode: "stub" };
      }
      const scopes = parseBusinessScopesFromRow(row.business_scopes);
      if (!rowMatchesScenario(scopes, "req_analysis")) {
        return { mode: "stub" };
      }
      if (row.kind === "stub") {
        return { mode: "stub" };
      }
      const creds = resolveCredentialsForRow(row);
      if (!creds?.apiKey) {
        return { mode: "openai", missingKey: true, profileId };
      }
      return { mode: "openai", credentials: creds };
    },

    /**
     * @param {{
     *   id: string,
     *   displayName: string,
     *   kind: "stub" | "openai_compat",
     *   baseUrl?: string | null,
     *   defaultModel?: string | null,
     *   enabled?: boolean,
     *   sortOrder?: number,
     *   apiKey?: string | null,
     *   businessScopes?: unknown,
     *   userFacingHint?: string | null,
     * }} body
     */
    createProfileAdmin(body) {
      const id = String(body.id || "")
        .trim()
        .toLowerCase();
      if (!/^[a-z][a-z0-9_-]{0,62}$/.test(id)) {
        const err = new Error(
          "invalid id: use lowercase letters, digits, underscore, hyphen; max 63 chars",
        );
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      if (selRow.get(id)) {
        const err = new Error("llm profile id already exists");
        err.code = "CONFLICT";
        throw err;
      }
      const displayName = String(body.displayName || "").trim();
      if (!displayName) {
        const err = new Error("displayName required");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      const kind = body.kind;
      if (kind !== "stub" && kind !== "openai_compat") {
        const err = new Error("invalid kind");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      if (kind === "openai_compat" && body.apiKey) {
        if (!encryptApiKeySecret(body.apiKey)) {
          const err = new Error(
            "set FORGE_PLATFORM_ENCRYPTION_KEY (64 hex chars) before storing API keys in DB",
          );
          err.code = "VALIDATION_ERROR";
          throw err;
        }
      }
      const ts = new Date().toISOString();
      const apiKeyEnc =
        kind === "openai_compat" && body.apiKey && String(body.apiKey).trim()
          ? encryptApiKeySecret(String(body.apiKey).trim())
          : null;
      const scopesJson = normalizeBusinessScopesForDb(body.businessScopes);
      const hint =
        body.userFacingHint != null && String(body.userFacingHint).trim()
          ? String(body.userFacingHint).trim().slice(0, 500)
          : null;
      db.prepare(
        `
        INSERT INTO llm_profiles (
          id, display_name, kind, base_url, default_model, enabled, sort_order, api_key_enc,
          business_scopes, user_facing_hint, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(
        id,
        displayName,
        kind,
        body.baseUrl != null && String(body.baseUrl).trim() ? String(body.baseUrl).trim() : null,
        body.defaultModel != null && String(body.defaultModel).trim()
          ? String(body.defaultModel).trim()
          : null,
        body.enabled === false ? 0 : 1,
        Number(body.sortOrder) || 0,
        apiKeyEnc,
        scopesJson,
        hint,
        ts,
        ts,
      );
      return this.getForAdmin(id);
    },

    /**
     * @param {string} id
     * @param {{
     *   displayName?: string,
     *   kind?: "stub" | "openai_compat",
     *   baseUrl?: string | null,
     *   defaultModel?: string | null,
     *   enabled?: boolean,
     *   sortOrder?: number,
     *   apiKey?: string | null,
     *   businessScopes?: unknown,
     *   userFacingHint?: string | null,
     * }} patch
     */
    updateProfileAdmin(id, patch) {
      const row = /** @type {Record<string, unknown> | undefined} */ (selRow.get(id));
      if (!row) {
        const err = new Error("llm profile not found");
        err.code = "NOT_FOUND";
        throw err;
      }
      const displayName =
        patch.displayName !== undefined ? String(patch.displayName || "").trim() : String(row.display_name);
      if (!displayName) {
        const err = new Error("displayName required");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      const kind = patch.kind !== undefined ? patch.kind : /** @type {"stub"|"openai_compat"} */ (row.kind);
      if (kind !== "stub" && kind !== "openai_compat") {
        const err = new Error("invalid kind");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      let apiKeyEnc = row.api_key_enc ? String(row.api_key_enc) : null;
      if (patch.apiKey !== undefined && patch.apiKey !== null && String(patch.apiKey).trim()) {
        const enc = encryptApiKeySecret(String(patch.apiKey).trim());
        if (!enc) {
          const err = new Error(
            "set FORGE_PLATFORM_ENCRYPTION_KEY (64 hex chars) before storing API keys in DB",
          );
          err.code = "VALIDATION_ERROR";
          throw err;
        }
        apiKeyEnc = enc;
      }
      const scopesJson =
        patch.businessScopes !== undefined
          ? normalizeBusinessScopesForDb(patch.businessScopes)
          : String(row.business_scopes || JSON.stringify(["*"]));
      const userHint =
        patch.userFacingHint !== undefined
          ? patch.userFacingHint != null && String(patch.userFacingHint).trim()
            ? String(patch.userFacingHint).trim().slice(0, 500)
            : null
          : row.user_facing_hint
            ? String(row.user_facing_hint)
            : null;
      const ts = new Date().toISOString();
      const r = db
        .prepare(
          `
        UPDATE llm_profiles SET
          display_name = ?, kind = ?, base_url = ?, default_model = ?, enabled = ?, sort_order = ?, api_key_enc = ?,
          business_scopes = ?, user_facing_hint = ?, updated_at = ?
        WHERE id = ?
      `,
        )
        .run(
          displayName,
          kind,
          patch.baseUrl !== undefined
            ? patch.baseUrl != null && String(patch.baseUrl).trim()
              ? String(patch.baseUrl).trim()
              : null
            : row.base_url,
          patch.defaultModel !== undefined
            ? patch.defaultModel != null && String(patch.defaultModel).trim()
              ? String(patch.defaultModel).trim()
              : null
            : row.default_model,
          patch.enabled === false ? 0 : patch.enabled === true ? 1 : row.enabled,
          patch.sortOrder !== undefined ? Number(patch.sortOrder) || 0 : row.sort_order,
          kind === "stub" ? null : apiKeyEnc,
          scopesJson,
          userHint,
          ts,
          id,
        );
      assertRow(id, r);
      return this.getForAdmin(id);
    },

    /** @param {string} id */
    deleteProfileAdmin(id) {
      if (id === "stub") {
        const err = new Error("cannot delete built-in stub profile");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      const r = db.prepare("DELETE FROM llm_profiles WHERE id = ?").run(id);
      assertRow(id, r);
    },

    close() {
      db.close();
    },
  };
}
