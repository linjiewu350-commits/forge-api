import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * @param {string} plain
 */
export function hashPassword(plain) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(plain, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

/**
 * @param {string} plain
 * @param {string} stored salt:hex
 */
export function verifyPassword(plain, stored) {
  const parts = stored.split(":");
  if (parts.length !== 2) {
    return false;
  }
  const [salt, hash] = parts;
  const h = scryptSync(plain, salt, 64).toString("hex");
  try {
    return timingSafeEqual(Buffer.from(h, "hex"), Buffer.from(hash, "hex"));
  } catch {
    return false;
  }
}
