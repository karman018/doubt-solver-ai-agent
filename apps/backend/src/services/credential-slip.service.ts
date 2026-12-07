import crypto from 'node:crypto';
import type { BulkCredentialSlip, OneTimeCredentialEntry } from '@doubtsolver/shared';

const SLIP_TTL_MS = 15 * 60 * 1000; // 15 minutes
const EPHEMERAL_KEY = crypto.randomBytes(32);

interface SealedSlipRecord {
  slipId: string;
  schoolId: string;
  adminId: string;
  jobId?: string;
  iv: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
  count: number;
  createdAt: number;
  expiresAt: string;
  retrieved: boolean;
}

const slipStore = new Map<string, SealedSlipRecord>();

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%^&*';
const ALL_CHARS = UPPER + LOWER + DIGITS + SYMBOLS;

function pickRandomChar(alphabet: string): string {
  const idx = crypto.randomInt(0, alphabet.length);
  return alphabet[idx]!;
}

/**
 * Generates a unique 14-character CSPRNG initial password containing
 * uppercase, lowercase, numeric, and symbol characters.
 */
export function generateStrongTemporaryPassword(): string {
  const chars = [
    pickRandomChar(UPPER),
    pickRandomChar(UPPER),
    pickRandomChar(LOWER),
    pickRandomChar(LOWER),
    pickRandomChar(DIGITS),
    pickRandomChar(DIGITS),
    pickRandomChar(SYMBOLS),
    pickRandomChar(SYMBOLS),
  ];
  for (let i = chars.length; i < 14; i++) {
    chars.push(pickRandomChar(ALL_CHARS));
  }
  // Fisher-Yates shuffle using CSPRNG
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join('');
}

function purgeExpiredSlips(): void {
  const now = Date.now();
  for (const [id, rec] of slipStore.entries()) {
    if (now > new Date(rec.expiresAt).getTime() || rec.retrieved) {
      slipStore.delete(id);
    }
  }
}

function sealEntries(entries: OneTimeCredentialEntry[]): {
  iv: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
} {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', EPHEMERAL_KEY, iv);
  const plaintext = Buffer.from(JSON.stringify(entries), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, authTag: cipher.getAuthTag(), ciphertext: encrypted };
}

function unsealEntries(rec: SealedSlipRecord): OneTimeCredentialEntry[] {
  const decipher = crypto.createDecipheriv('aes-256-gcm', EPHEMERAL_KEY, rec.iv);
  decipher.setAuthTag(rec.authTag);
  const decrypted = Buffer.concat([decipher.update(rec.ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as OneTimeCredentialEntry[];
}

export const credentialSlipService = {
  /**
   * Appends or creates a sealed one-time credential slip strictly held in RAM
   * (encrypted with process-local AES-256-GCM key, never written to DB or logs).
   */
  appendToSlip(params: {
    slipId?: string;
    schoolId: string;
    adminId: string;
    jobId?: string;
    newEntries: OneTimeCredentialEntry[];
  }): { slipId: string; expiresAt: string; count: number } | null {
    if (params.newEntries.length === 0) return null;
    purgeExpiredSlips();

    const existing = params.slipId ? slipStore.get(params.slipId) : undefined;
    if (
      existing &&
      !existing.retrieved &&
      existing.schoolId === params.schoolId &&
      existing.adminId === params.adminId &&
      Date.now() <= new Date(existing.expiresAt).getTime()
    ) {
      const merged = [...unsealEntries(existing), ...params.newEntries];
      const sealed = sealEntries(merged);
      existing.iv = sealed.iv;
      existing.authTag = sealed.authTag;
      existing.ciphertext = sealed.ciphertext;
      existing.count = merged.length;
      return { slipId: existing.slipId, expiresAt: existing.expiresAt, count: merged.length };
    }

    const slipId = params.slipId || crypto.randomUUID();
    const expiresAt = new Date(Date.now() + SLIP_TTL_MS).toISOString();
    const sealed = sealEntries(params.newEntries);
    slipStore.set(slipId, {
      slipId,
      schoolId: params.schoolId,
      adminId: params.adminId,
      jobId: params.jobId,
      iv: sealed.iv,
      authTag: sealed.authTag,
      ciphertext: sealed.ciphertext,
      count: params.newEntries.length,
      createdAt: Date.now(),
      expiresAt,
      retrieved: false,
    });
    return { slipId, expiresAt, count: params.newEntries.length };
  },

  hasActiveSlip(slipId: string | undefined, schoolId: string, adminId: string): boolean {
    if (!slipId) return false;
    purgeExpiredSlips();
    const rec = slipStore.get(slipId);
    if (!rec || rec.retrieved) return false;
    if (rec.schoolId !== schoolId || rec.adminId !== adminId) return false;
    return Date.now() <= new Date(rec.expiresAt).getTime();
  },

  /**
   * Read-once credential reveal: verifies same school + issuing admin,
   * decrypts entries, and immediately destroys the in-memory secret payload.
   */
  revealAndConsume(params: {
    slipId: string;
    schoolId: string;
    adminId: string;
  }): { status: 'ok'; slip: BulkCredentialSlip } | { status: 'not_found' | 'forbidden' | 'expired' } {
    const rec = slipStore.get(params.slipId);
    if (!rec || rec.retrieved) {
      return { status: 'not_found' };
    }
    if (rec.schoolId !== params.schoolId || rec.adminId !== params.adminId) {
      return { status: 'forbidden' };
    }
    if (Date.now() > new Date(rec.expiresAt).getTime()) {
      slipStore.delete(params.slipId);
      return { status: 'expired' };
    }

    const entries = unsealEntries(rec);
    rec.retrieved = true;
    slipStore.delete(params.slipId);

    return {
      status: 'ok',
      slip: {
        slipId: rec.slipId,
        expiresAt: rec.expiresAt,
        count: entries.length,
        entries,
        warning:
          'One-time onboarding slip: print or distribute securely offline now. These temporary passwords cannot be viewed again once closed; lost credentials require admin reset/reissue.',
      },
    };
  },

  /** Test helper only */
  clearAll(): void {
    slipStore.clear();
  },
};
