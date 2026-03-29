import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { hashPassword, verifyPassword } from "./password.js";

/**
 * 开发环境未配置 `FORGE_ADMIN_EMAILS` 时使用的默认管理员邮箱（与 `docs/ADMIN.md` 一致）。
 * 生产环境 `NODE_ENV=production` 且未配置时**不**授予任何「环境变量式」管理员，需显式设置 `FORGE_ADMIN_EMAILS`。
 */
export const FORGE_DEFAULT_DEV_ADMIN_EMAIL = "admin@forge.local";

/**
 * @typedef {"user" | "admin"} UserRole
 */

/**
 * @typedef {{ id: string, email: string, passwordHash: string, displayName: string, createdAt: string, role?: UserRole }} UserRow
 */

/**
 * @param {UserRow} row
 * @param {Set<string>} adminEmails
 * @returns {UserRole}
 */
function effectiveRole(row, adminEmails) {
  if (adminEmails.has(row.email.toLowerCase())) {
    return "admin";
  }
  if (row.role === "admin") {
    return "admin";
  }
  return "user";
}

/**
 * @returns {Set<string>}
 */
function loadAdminEmailSet() {
  const fromEnv = String(process.env.FORGE_ADMIN_EMAILS || "")
    .trim()
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (fromEnv.length > 0) {
    return new Set(fromEnv);
  }
  if (process.env.NODE_ENV === "production") {
    return new Set();
  }
  return new Set([FORGE_DEFAULT_DEV_ADMIN_EMAIL.toLowerCase()]);
}

/**
 * @param {{ filePath: string }} opts
 */
export function createUserStore({ filePath }) {
  const dir = path.dirname(path.resolve(filePath));
  mkdirSync(dir, { recursive: true });

  let state = loadState(filePath);
  /** @type {Map<string, UserRow>} */
  const usersById = new Map();
  /** @type {Map<string, string>} email -> id */
  const emailToId = new Map();

  for (const u of Object.values(state.usersById)) {
    if (u && typeof u === "object" && "id" in u && typeof u.id === "string") {
      const row = /** @type {UserRow} */ (u);
      usersById.set(row.id, row);
      emailToId.set(row.email.toLowerCase(), row.id);
    }
  }

  function persist() {
    const payload = {
      seq: state.seq,
      usersById: Object.fromEntries(usersById),
    };
    const target = path.resolve(filePath);
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(payload, null, 0)}\n`, "utf8");
    renameSync(tmp, target);
  }

  return {
    /**
     * @param {{ email: string, password: string, displayName: string }} input
     */
    async createUser(input) {
      const email = String(input.email || "")
        .trim()
        .toLowerCase();
      const password = String(input.password || "");
      const displayName = String(input.displayName || "").trim() || email.split("@")[0] || "用户";
      if (!email.includes("@") || email.length < 3) {
        const err = new Error("invalid email");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      if (password.length < 6) {
        const err = new Error("password must be at least 6 characters");
        err.code = "VALIDATION_ERROR";
        throw err;
      }
      if (emailToId.has(email)) {
        const err = new Error("email already registered");
        err.code = "CONFLICT";
        throw err;
      }
      state.seq += 1;
      const id = `usr_${state.seq}`;
      const row = {
        id,
        email,
        passwordHash: hashPassword(password),
        displayName,
        role: /** @type {UserRole} */ ("user"),
        createdAt: new Date().toISOString(),
      };
      usersById.set(id, row);
      emailToId.set(email, id);
      persist();
      return publicUser(row);
    },

    /**
     * @param {string} email
     * @param {string} password
     * @returns {Promise<{ id: string, email: string, displayName: string, role: UserRole, createdAt: string } | undefined>}
     */
    async validateLogin(email, password) {
      const key = String(email || "")
        .trim()
        .toLowerCase();
      const id = emailToId.get(key);
      if (!id) {
        return undefined;
      }
      const row = usersById.get(id);
      if (!row || !verifyPassword(String(password), row.passwordHash)) {
        return undefined;
      }
      return publicUser(row);
    },

    /** @param {string} id */
    async getById(id) {
      const u = usersById.get(id);
      return u ? publicUser(u) : undefined;
    },

    async countUsers() {
      return usersById.size;
    },

    async close() {},
  };
}

/**
 * @param {UserRow} row
 */
function publicUser(row) {
  const adminEmails = loadAdminEmailSet();
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    createdAt: row.createdAt,
    role: effectiveRole(row, adminEmails),
  };
}

/**
 * @param {string} filePath
 * @returns {{ seq: number, usersById: Record<string, unknown> }}
 */
function loadState(filePath) {
  const resolved = path.resolve(filePath);
  if (!existsSync(resolved)) {
    return { seq: 0, usersById: {} };
  }
  try {
    const raw = readFileSync(resolved, "utf8");
    const data = JSON.parse(raw);
    const seq = typeof data.seq === "number" && data.seq >= 0 ? data.seq : 0;
    const usersById =
      data.usersById && typeof data.usersById === "object" ? data.usersById : {};
    return { seq, usersById };
  } catch {
    return { seq: 0, usersById: {} };
  }
}
