import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM。密钥：`FORGE_PLATFORM_ENCRYPTION_KEY` = 64 位 hex（32 字节）。
 */

/**
 * @returns {Buffer | null}
 */
export function getPlatformEncryptionKey() {
  const hex = String(process.env.FORGE_PLATFORM_ENCRYPTION_KEY || "").trim();
  if (!hex) {
    return null;
  }
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("FORGE_PLATFORM_ENCRYPTION_KEY must be 64 hex characters (32 bytes)");
  }
  return Buffer.from(hex, "hex");
}

/**
 * @param {string} plain
 * @returns {string | null} base64 blob or null if no key / empty plain
 */
export function encryptApiKeySecret(plain) {
  const key = getPlatformEncryptionKey();
  if (!key || !plain) {
    return null;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

/**
 * @param {string} blob base64
 * @returns {string | null}
 */
export function decryptApiKeySecret(blob) {
  const key = getPlatformEncryptionKey();
  if (!key || !blob) {
    return null;
  }
  try {
    const buf = Buffer.from(blob, "base64");
    if (buf.length < 12 + 16) {
      return null;
    }
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * 是否允许在管理后台写入加密密钥（生产应始终配置）。
 */
export function canEncryptStoredSecrets() {
  return getPlatformEncryptionKey() !== null;
}
