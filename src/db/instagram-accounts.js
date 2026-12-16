import {
  encryptAccessToken,
  decryptAccessToken,
} from "../lib/token-crypto.js";
import { isValidId } from "../lib/validation.js";

// D1 repository for Instagram account credentials.
export async function saveInstagramAccount(
  env,
  {
    instagramUserId,
    username,
    accessToken,
    tokenExpiresAt = null,
    scopes = null,
  }
) {
  if (!env.DB) {
    throw new Error("DB binding is missing.");
  }

  if (!isValidId(instagramUserId)) {
    throw new Error("Invalid Instagram user ID.");
  }

  if (
    typeof username !== "string" ||
    !username.trim() ||
    username.length > 255
  ) {
    throw new Error("Invalid Instagram username.");
  }

  if (
    typeof accessToken !== "string" ||
    !accessToken
  ) {
    throw new Error("Invalid Instagram access token.");
  }

  if (
    tokenExpiresAt !== null &&
    (!Number.isSafeInteger(tokenExpiresAt) || tokenExpiresAt < 0)
  ) {
    throw new Error("Invalid token expiration timestamp.");
  }

  const encryptedToken = await encryptAccessToken(
    accessToken,
    env
  );

  const now = Math.floor(Date.now() / 1000);

  const serializedScopes =
    scopes === null
      ? null
      : Array.isArray(scopes)
        ? JSON.stringify(scopes)
        : String(scopes);

  // 기존 Instagram 계정 확인
  const existingAccount = await env.DB
    .prepare(`
      SELECT user_id
      FROM instagram_accounts
      WHERE instagram_user_id = ?
    `)
    .bind(instagramUserId)
    .first();

  if (existingAccount) {
    // 기존 사용자의 계정 정보 갱신
    await env.DB
      .prepare(`
        UPDATE instagram_accounts
        SET
          username = ?,
          access_token_encrypted = ?,
          access_token_iv = ?,
          token_expires_at = ?,
          scopes = ?,
          updated_at = ?
        WHERE instagram_user_id = ?
      `)
      .bind(
        username.trim(),
        encryptedToken.encrypted,
        encryptedToken.iv,
        tokenExpiresAt,
        serializedScopes,
        now,
        instagramUserId
      )
      .run();

    return {
      userId: existingAccount.user_id,
      instagramUserId,
      created: false,
    };
  }

  // 신규 사용자 생성
  const userId = crypto.randomUUID();

  // 사용자와 Instagram 계정을 함께 저장
  await env.DB.batch([
    env.DB
      .prepare(`
        INSERT INTO users (
          id,
          created_at
        )
        VALUES (?, ?)
      `)
      .bind(userId, now),

    env.DB
      .prepare(`
        INSERT INTO instagram_accounts (
          instagram_user_id,
          user_id,
          username,
          access_token_encrypted,
          access_token_iv,
          token_expires_at,
          scopes,
          connected_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        instagramUserId,
        userId,
        username.trim(),
        encryptedToken.encrypted,
        encryptedToken.iv,
        tokenExpiresAt,
        serializedScopes,
        now,
        now
      ),
  ]);

  return {
    userId,
    instagramUserId,
    created: true,
  };
}

export async function getInstagramAccessToken(env, instagramUserId) {
  if (!env.DB) {
    throw new Error("DB binding is missing.");
  }

  const account = await env.DB
    .prepare(`
      SELECT
        access_token_encrypted,
        access_token_iv
      FROM instagram_accounts
      WHERE instagram_user_id = ?
    `)
    .bind(instagramUserId)
    .first();

  if (!account) {
    return null;
  }

  return decryptAccessToken(
    account.access_token_encrypted,
    account.access_token_iv,
    env
  );
}
