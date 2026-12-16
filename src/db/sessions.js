import { SESSION_TTL_SECONDS } from "../config.js";
import {
  generateSessionToken,
  hashSessionToken,
} from "../lib/token-crypto.js";

// D1 repository and operations for per-device Healthagram sessions.
export async function createSession(
  env,
  {
    userId,
    deviceName = null,
  }
) {
  if (!env.DB) {
    throw new Error("D1 binding is missing.");
  }

  if (!userId || typeof userId !== "string") {
    throw new Error("Invalid user ID.");
  }

  const token = generateSessionToken();
  const tokenHash = await hashSessionToken(token);

  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + SESSION_TTL_SECONDS;
  const sessionId = crypto.randomUUID();

  const normalizedDeviceName =
    typeof deviceName === "string"
      ? deviceName.trim().slice(0, 120)
      : null;

  const result = await env.DB.prepare(`
    INSERT INTO sessions (
      id,
      user_id,
      token_hash,
      device_name,
      expires_at,
      last_used_at,
      revoked_at,
      created_at
    )
    SELECT ?, ?, ?, ?, ?, ?, NULL, ?
    WHERE EXISTS (
      SELECT 1
      FROM instagram_accounts
      WHERE user_id = ?
    )
  `)
    .bind(
      sessionId,
      userId,
      tokenHash,
      normalizedDeviceName,
      expiresAt,
      now,
      now,
      userId
    )
    .run();

  if (result.meta.changes !== 1) {
    throw new Error("Instagram account is not connected.");
  }

  // 원문 토큰은 이 시점에만 반환한다.
  // DB에는 SHA-256 해시만 저장된다.
  return {
    sessionId,
    sessionToken: token,
    expiresAt,
  };
}

// 요청의 Session Token 검증
export async function authenticateSession(request, env) {
  if (!env.DB) {
    throw new Error("D1 binding is missing.");
  }

  const authorization =
    request.headers.get("Authorization");

  if (!authorization?.startsWith("Bearer ")) {
    return null;
  }

  const token = authorization.slice(7).trim();

  // 32바이트 토큰의 16진수 표현은 64자다.
  if (!/^[a-f0-9]{64}$/.test(token)) {
    return null;
  }

  const tokenHash = await hashSessionToken(token);
  const now = Math.floor(Date.now() / 1000);

  const session = await env.DB.prepare(`
    SELECT
      s.id AS session_id,
      s.user_id,
      ia.instagram_user_id,
      ia.username
    FROM sessions s
    INNER JOIN instagram_accounts ia
      ON ia.user_id = s.user_id
    WHERE s.token_hash = ?
      AND s.revoked_at IS NULL
      AND s.expires_at > ?
    LIMIT 1
  `)
    .bind(tokenHash, now)
    .first();

  if (!session) {
    return null;
  }

  await env.DB.prepare(`
    UPDATE sessions
    SET last_used_at = ?
    WHERE id = ?
  `)
    .bind(now, session.session_id)
    .run();

  return {
    sessionId: session.session_id,
    userId: session.user_id,
    instagramUserId: session.instagram_user_id,
    username: session.username,
  };
}

// 특정 기기의 세션 폐기
export async function revokeSession(env, token) {
  if (!env.DB) {
    throw new Error("D1 binding is missing.");
  }

  if (
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/.test(token)
  ) {
    return false;
  }

  const tokenHash = await hashSessionToken(token);
  const now = Math.floor(Date.now() / 1000);

  const result = await env.DB.prepare(`
    UPDATE sessions
    SET revoked_at = ?
    WHERE token_hash = ?
      AND revoked_at IS NULL
  `)
    .bind(now, tokenHash)
    .run();

  return result.meta.changes > 0;
}

// 사용자의 모든 기기 세션 폐기
export async function revokeAllSessions(env, userId) {
  if (!env.DB) {
    throw new Error("D1 binding is missing.");
  }

  const now = Math.floor(Date.now() / 1000);

  const result = await env.DB.prepare(`
    UPDATE sessions
    SET revoked_at = ?
    WHERE user_id = ?
      AND revoked_at IS NULL
  `)
    .bind(now, userId)
    .run();

  return result.meta.changes;
}
