import Database from "better-sqlite3";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  FORGE_APPLICATION_BUNDLE,
  FORGE_APPLICATION_BUNDLE_VERSION,
  isApplicationWorkflowPhase,
} from "@forge/contracts";

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   body: string,
 *   status: "open" | "done" | "deferred",
 *   priority: "low" | "med" | "high",
 *   acceptance: string,
 * }} ApplicationRequirementItem
 */

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   description: string,
 *   workflowPhase: string,
 *   requirements: ApplicationRequirementItem[],
 *   prdMarkdown: string,
 *   architectureNotes: string,
 *   createdAt: string,
 *   updatedAt: string,
 * }} ForgeApplicationPublic
 */

const REQ_STATUS = new Set(["open", "done", "deferred"]);
const REQ_PRIORITY = new Set(["low", "med", "high"]);

/**
 * @param {unknown} raw
 * @returns {ApplicationRequirementItem[]}
 */
export function normalizeRequirementsInput(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  /** @type {ApplicationRequirementItem[]} */
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const o = /** @type {Record<string, unknown>} */ (item);
    const title = typeof o.title === "string" ? o.title.trim() : "";
    if (title.length === 0) {
      continue;
    }
    let id = typeof o.id === "string" && o.id.trim().length > 0 ? o.id.trim() : randomUUID();
    const body = typeof o.body === "string" ? o.body : "";
    let status = typeof o.status === "string" ? o.status : "open";
    if (!REQ_STATUS.has(status)) {
      status = "open";
    }
    let priority = typeof o.priority === "string" ? o.priority : "med";
    if (!REQ_PRIORITY.has(priority)) {
      priority = "med";
    }
    const acceptance = typeof o.acceptance === "string" ? o.acceptance : "";
    if (!out.every((r) => r.id !== id)) {
      id = randomUUID();
    }
    out.push({
      id,
      title,
      body,
      status: /** @type {"open" | "done" | "deferred"} */ (status),
      priority: /** @type {"low" | "med" | "high"} */ (priority),
      acceptance,
    });
  }
  return out;
}

/**
 * @param {string | null | undefined} s
 */
function parseRequirementsColumn(s) {
  try {
    const raw = JSON.parse(s != null && s !== "" ? String(s) : "[]");
    return normalizeRequirementsInput(raw);
  } catch {
    return [];
  }
}

/**
 * @param {import("better-sqlite3").Database} db
 */
function migrateForgeApplications(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS forge_applications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      workflow_phase TEXT NOT NULL DEFAULT 'requirements',
      requirements_json TEXT NOT NULL DEFAULT '[]',
      prd_markdown TEXT,
      architecture_notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_forge_applications_user ON forge_applications(user_id);
  `);
}

/**
 * @param {{ filePath: string }} opts
 */
export function createApplicationStore(opts) {
  const filePath = path.resolve(opts.filePath);
  const db = new Database(filePath);
  db.pragma("journal_mode = WAL");
  migrateForgeApplications(db);

  const rowToApp = (row) =>
    /** @type {ForgeApplicationPublic} */ ({
      id: row.id,
      name: row.name,
      description: row.description ?? "",
      workflowPhase: row.workflow_phase,
      requirements: parseRequirementsColumn(row.requirements_json),
      prdMarkdown: row.prd_markdown ?? "",
      architectureNotes: row.architecture_notes ?? "",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });

  return {
    /**
     * @param {string} userId
     * @returns {ForgeApplicationPublic[]}
     */
    listByUser(userId) {
      const rows = db
        .prepare(
          `SELECT * FROM forge_applications WHERE user_id = ? ORDER BY datetime(updated_at) DESC`,
        )
        .all(userId);
      return rows.map((row) => rowToApp(/** @type {*} */ (row)));
    },

    /**
     * @param {string} userId
     * @param {{ name: string, description?: string, workflowPhase?: string, requirements?: unknown }} body
     */
    create(userId, body) {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (name.length === 0) {
        throw new Error("application name required");
      }
      const description =
        typeof body.description === "string" ? body.description.trim() : "";
      let phase = typeof body.workflowPhase === "string" ? body.workflowPhase.trim() : "requirements";
      if (!isApplicationWorkflowPhase(phase)) {
        phase = "requirements";
      }
      const requirements = normalizeRequirementsInput(body.requirements);
      const now = new Date().toISOString();
      const id = randomUUID();
      db.prepare(
        `INSERT INTO forge_applications (
          id, user_id, name, description, workflow_phase, requirements_json, prd_markdown, architecture_notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        userId,
        name,
        description || null,
        phase,
        JSON.stringify(requirements),
        "",
        "",
        now,
        now,
      );
      return this.get(userId, id);
    },

    /**
     * @param {string} userId
     * @param {string} id
     */
    get(userId, id) {
      const row = db
        .prepare(`SELECT * FROM forge_applications WHERE id = ? AND user_id = ?`)
        .get(id, userId);
      if (!row) {
        return undefined;
      }
      return rowToApp(/** @type {*} */ (row));
    },

    /**
     * @param {string} userId
     * @param {string} id
     * @param {{
     *   name?: string,
     *   description?: string,
     *   workflowPhase?: string,
     *   requirements?: unknown,
     *   prdMarkdown?: string | null,
     *   architectureNotes?: string | null,
     * }} patch
     */
    patch(userId, id, patch) {
      const cur = this.get(userId, id);
      if (!cur) {
        return undefined;
      }
      let name = cur.name;
      if (typeof patch.name === "string") {
        const t = patch.name.trim();
        if (t.length === 0) {
          throw new Error("application name cannot be empty");
        }
        name = t;
      }
      let description = cur.description;
      if (typeof patch.description === "string") {
        description = patch.description.trim();
      }
      let workflowPhase = cur.workflowPhase;
      if (typeof patch.workflowPhase === "string") {
        const p = patch.workflowPhase.trim();
        if (isApplicationWorkflowPhase(p)) {
          workflowPhase = p;
        }
      }
      let requirements = cur.requirements;
      if (patch.requirements !== undefined) {
        requirements = normalizeRequirementsInput(patch.requirements);
      }
      let prdMarkdown = cur.prdMarkdown;
      if (typeof patch.prdMarkdown === "string") {
        prdMarkdown = patch.prdMarkdown;
      } else if (patch.prdMarkdown === null) {
        prdMarkdown = "";
      }
      let architectureNotes = cur.architectureNotes;
      if (typeof patch.architectureNotes === "string") {
        architectureNotes = patch.architectureNotes;
      } else if (patch.architectureNotes === null) {
        architectureNotes = "";
      }
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE forge_applications SET
          name = ?, description = ?, workflow_phase = ?, requirements_json = ?, prd_markdown = ?, architecture_notes = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(
        name,
        description || null,
        workflowPhase,
        JSON.stringify(requirements),
        prdMarkdown,
        architectureNotes,
        now,
        id,
        userId,
      );
      return this.get(userId, id);
    },

    /**
     * @param {string} userId
     * @param {string} id
     * @returns {boolean}
     */
    delete(userId, id) {
      const r = db.prepare(`DELETE FROM forge_applications WHERE id = ? AND user_id = ?`).run(id, userId);
      return r.changes > 0;
    },

    /**
     * @param {string} userId
     * @param {string} id
     */
    exportBundle(userId, id) {
      const app = this.get(userId, id);
      if (!app) {
        return undefined;
      }
      return {
        [FORGE_APPLICATION_BUNDLE]: FORGE_APPLICATION_BUNDLE_VERSION,
        exportedAt: new Date().toISOString(),
        sourceApplicationId: app.id,
        application: {
          name: app.name,
          description: app.description,
          workflowPhase: app.workflowPhase,
          requirements: app.requirements,
          prdMarkdown: app.prdMarkdown,
          architectureNotes: app.architectureNotes,
        },
      };
    },

    /**
     * @param {string} userId
     * @param {unknown} bundle
     * @param {{ nameSuffix?: string }} [opts]
     */
    importFromBundle(userId, bundle, opts = {}) {
      if (!bundle || typeof bundle !== "object") {
        throw new Error("invalid import bundle");
      }
      const b = /** @type {Record<string, unknown>} */ (bundle);
      const ver = b[FORGE_APPLICATION_BUNDLE];
      if (ver !== FORGE_APPLICATION_BUNDLE_VERSION) {
        throw new Error("unsupported forgeApplicationBundle version");
      }
      const appRaw = b.application;
      if (!appRaw || typeof appRaw !== "object") {
        throw new Error("bundle.application missing");
      }
      const app = /** @type {Record<string, unknown>} */ (appRaw);
      const nameBase = typeof app.name === "string" ? app.name.trim() : "";
      if (nameBase.length === 0) {
        throw new Error("bundle.application.name required");
      }
      const suffix = typeof opts.nameSuffix === "string" ? opts.nameSuffix.trim() : "";
      const name = suffix ? `${nameBase}${suffix}` : nameBase;
      const description = typeof app.description === "string" ? app.description : "";
      let workflowPhase =
        typeof app.workflowPhase === "string" ? app.workflowPhase : "requirements";
      if (!isApplicationWorkflowPhase(workflowPhase)) {
        workflowPhase = "requirements";
      }
      const requirements = normalizeRequirementsInput(app.requirements);
      const prdMarkdown = typeof app.prdMarkdown === "string" ? app.prdMarkdown : "";
      const architectureNotes =
        typeof app.architectureNotes === "string" ? app.architectureNotes : "";
      const now = new Date().toISOString();
      const id = randomUUID();
      db.prepare(
        `INSERT INTO forge_applications (
          id, user_id, name, description, workflow_phase, requirements_json, prd_markdown, architecture_notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        userId,
        name,
        description || null,
        workflowPhase,
        JSON.stringify(requirements),
        prdMarkdown,
        architectureNotes,
        now,
        now,
      );
      return this.get(userId, id);
    },

    close() {
      db.close();
    },
  };
}
