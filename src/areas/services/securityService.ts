import crypto from "crypto";
import { passesCardLuhn } from '../lib/cardNumberMask';
import { byCodeUnit } from '../lib/codeUnitOrder';
import { maskEmails } from '../lib/textShape';
import {
  currentEncryptKey,
  FIELD_CIPHER,
  isKnownCipher,
  keyForVersion,
  legacyDecryptCandidates,
  parseBlob,
} from './encryptionKeyring';

export class SecurityService {
  private static deterministicStringify(obj: unknown): string {
    if (obj === null || typeof obj !== 'object') {
      return JSON.stringify(obj);
    }
    if (Array.isArray(obj)) {
      return '[' + obj.map(this.deterministicStringify.bind(this)).join(',') + ']';
    }
    const keys = Object.keys(obj).sort(byCodeUnit);
    return '{' + keys.map(k => JSON.stringify(k) + ':' + this.deterministicStringify((obj as Record<string, unknown>)[k])).join(',') + '}';
  }

  static canonicalForensicPayload(data: unknown): unknown {
    if (data === null || typeof data !== 'object') return data;
    const { verification: _verification, ...rest } = data as Record<string, unknown>;
    return rest;
  }

  /**
   * Generates a forensic hash for an entity state
   * Used for "Vault" integrity and "Audit Trail" verification
   */
  static generateForensicHash(data: unknown): string {
    const payload = this.canonicalForensicPayload(data);
    const serialized = this.deterministicStringify(payload);
    const salt = process.env.SYSTEM_SALT;
    if (!salt) {
      throw new Error("SYSTEM_SALT environment variable is not set. Refusing to generate a forensic hash with a fallback.");
    }
    return crypto.createHmac('sha256', salt)
      .update(serialized)
      .digest('hex');
  }

  /**
   * Verifies a payload against its recorded hash
   */
  static verifyIntegrity(data: unknown, hash: string): boolean {
    const currentHash = this.generateForensicHash(data);
    const a = Buffer.from(currentHash, 'utf8');
    const b = Buffer.from(hash, 'utf8');
    if (a.length !== b.length) {
      return false;
    }
    return crypto.timingSafeEqual(a, b);
  }

  /**
   * Sanitizes sensitive information for logs
   */
  static scrubPII(text: string): string {
    if (!text) return "";
    const beforeEmails = text
      // Secret API keys (LedgerFlow structured + legacy, Stripe, Google AI/Gemini)
      .replace(/\b(lf_id_[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?|lf_live_[a-zA-Z0-9_-]+|lf_test_[a-zA-Z0-9_-]+|sk_live_[a-zA-Z0-9_-]+|sk_test_[a-zA-Z0-9_-]+|AIza[a-zA-Z0-9_-]{30,45})\b/g, "[SECRET_KEY_REDACTED]")
      // Payment card numbers (13–19 digits including Amex 4-6-5, Luhn-checked or explicit 4x4 grouping)
      .replace(/(?<![A-Za-z0-9])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9])/g, candidate => {
        const digits = candidate.replace(/\D/g, '');
        if (passesCardLuhn(digits) || /^(?:\d{4}[ -]){3}\d{4}$/.test(candidate)) {
          return "[CREDIT_CARD_REDACTED]";
        }
        return candidate;
      });
    // Emails, in one pass (Sonar S8786)
    return maskEmails(beforeEmails, "[EMAIL_REDACTED]")
      // Formatted SSNs (e.g. 123-45-6789) or explicitly labeled SSN
      .replace(/\b\d{3}-\d{2}-\d{4}\b|\b(?:ssn|social security)[\s#:]*(\d{9})\b/gi, "[SSN_REDACTED]")
      // Formatted phone numbers (e.g. (123) 456-7890, +1 123-456-7890, 123.456.7890)
      .replace(/\b(?:\+?1[-. ]?)?\(?([0-9]{3})\)?[-. ]([0-9]{3})[-. ]([0-9]{4})\b/g, "[PHONE_REDACTED]")
      // Routing numbers with explicit context
      .replace(/\b(?:routing|aba|rtn)[\s#:]*(\d{9})\b/gi, "[ROUTING_REDACTED]")
      // Bank account numbers with explicit context
      .replace(/\b(?:acct|account|acc)[\s#:]*(\d{6,17})\b/gi, "[ACCOUNT_REDACTED]");
  }

  /**
   * Encrypts sensitive fields (such as banking access tokens) using AES-256-GCM under the
   * keyring's current key (SEC-0d). Blobs produced without any versioned key keep the exact
   * legacy `enc:<iv>:<tag>:<payload>` shape; once FIELD_ENCRYPTION_KEY(_VN) is configured the
   * version and the cipher are stamped into the blob (`enc:vN:aes256gcm:...`, PQ-5) so rotation,
   * re-encryption and a future cipher change are explicit.
   */
  static encryptSensitiveField(plainText: string): string {
    if (!plainText) return plainText;
    if (plainText.startsWith('enc:')) return plainText; // Prevent double encryption
    const { version, key } = currentEncryptKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    let encrypted = cipher.update(plainText, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');
    const versionPrefix = version >= 2 ? `v${version}:${FIELD_CIPHER}:` : '';
    return `enc:${versionPrefix}${iv.toString('hex')}:${authTag}:${encrypted}`;
  }

  /**
   * Decrypts AES-256-GCM encrypted fields. Versioned blobs (`enc:vN:...`) decrypt under the
   * keyring key for that exact version — an unconfigured version fails closed with a message
   * that names only the version. Legacy blobs (`enc:iv:tag:payload`) try the historical key
   * candidates in order; the GCM auth tag proves the right one.
   */
  static decryptSensitiveField(cipherText: string): string {
    if (!cipherText || !cipherText.startsWith('enc:')) return cipherText;
    const blob = parseBlob(cipherText);
    if (blob === null) return cipherText; // not a blob shape we produce — hand it back untouched, as before
    const { version, iv: ivHex, tag: tagHex, payload: encrypted } = blob;
    if (!isKnownCipher(blob.cipher)) {
      throw new Error(`Decryption failed: encrypted field uses cipher "${blob.cipher}", which this deployment does not support.`);
    }
    try {
      const keys = version === 1 ? legacyDecryptCandidates() : [keyForVersion(version)];
      let lastErr: unknown;
      for (const key of keys) {
        try {
          const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
          decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
          let decrypted = decipher.update(encrypted, 'hex', 'utf8');
          decrypted += decipher.final('utf8');
          return decrypted;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('no candidate key decrypted this field');
    } catch (err) {
      console.error("[SecurityService] Decryption failed:", err);
      throw new Error(`Decryption failed: tampered ciphertext or invalid key. ${(err as Error)?.message || ''}`, { cause: err });
    }
  }
}
