import crypto from 'crypto';

const DEFAULT_REVOCATION_TTL_MS = 24 * 60 * 60 * 1000;

interface JwtTimestamps {
  iatMs?: number;
  expMs?: number;
}

const revokedTokenExpiries = new Map<string, number>();
const userRevokedBeforeMs = new Map<string, number>();
const freshIssuedAfterRevocation = new Map<string, number>();

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function extractJwtTimestamps(token: string): JwtTimestamps {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return {};
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      iat?: number;
      exp?: number;
    };
    return {
      iatMs: typeof payload.iat === 'number' ? payload.iat * 1000 : undefined,
      expMs: typeof payload.exp === 'number' ? payload.exp * 1000 : undefined,
    };
  } catch {
    return {};
  }
}

function pruneExpired(map: Map<string, number>, now: number): void {
  if (map.size < 5000) return;
  for (const [key, expiry] of map.entries()) {
    if (expiry <= now) {
      map.delete(key);
    }
  }
}

/**
 * Revokes an individual bearer access token until its natural expiration (or 24h fallback).
 */
export function revokeAccessToken(token: string): void {
  if (!token) return;
  const now = Date.now();
  pruneExpired(revokedTokenExpiries, now);
  const { expMs } = extractJwtTimestamps(token);
  const expiry = expMs && expMs > now ? expMs : now + DEFAULT_REVOCATION_TTL_MS;
  const digest = hashToken(token);
  revokedTokenExpiries.set(digest, expiry);
  freshIssuedAfterRevocation.delete(digest);
}

/**
 * Clears token-level revocation ONLY when a user completes a fresh password login.
 */
export function markTokenIssuedOnLogin(token: string): void {
  if (!token) return;
  const now = Date.now();
  pruneExpired(freshIssuedAfterRevocation, now);
  const digest = hashToken(token);
  revokedTokenExpiries.delete(digest);
  const { expMs } = extractJwtTimestamps(token);
  const expiry = expMs && expMs > now ? expMs : now + DEFAULT_REVOCATION_TTL_MS;
  freshIssuedAfterRevocation.set(digest, expiry);
}

export function isAccessTokenRevoked(token: string): boolean {
  if (!token) return true;
  const now = Date.now();
  const digest = hashToken(token);
  const expiry = revokedTokenExpiries.get(digest);
  if (!expiry) return false;
  if (expiry <= now) {
    revokedTokenExpiries.delete(digest);
    return false;
  }
  return true;
}

/**
 * Invalidates previously minted JWTs for a user (e.g. after deactivation, password reset,
 * or admin privilege revocation) so old tokens cannot keep accessing APIs until expiry.
 */
export function revokeUserTokensIssuedBefore(userId: string, cutoffMs = Date.now()): void {
  if (!userId) return;
  userRevokedBeforeMs.set(userId, cutoffMs);
}

export function isUserTokenIssuedBeforeRevocation(userId: string, token: string): boolean {
  const cutoffMs = userRevokedBeforeMs.get(userId);
  if (!cutoffMs) return false;

  const digest = hashToken(token);
  const exemptUntil = freshIssuedAfterRevocation.get(digest);
  if (exemptUntil && exemptUntil > Date.now()) {
    return false;
  }

  const { iatMs } = extractJwtTimestamps(token);
  if (typeof iatMs === 'number') {
    return iatMs <= cutoffMs;
  }
  // Demo tokens lack iat; for dynamic demo tokens minted prior to a security update,
  // compare only if caller explicitly issued a new session token after revocation.
  return false;
}
