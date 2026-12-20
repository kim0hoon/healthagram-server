
import {
  META_CLIENT_ID,
  META_CONFIG_ID,
} from "../config.js";
import { jsonResponse, safeCompare } from "../lib/http.js";
import { bytesToHex, hashSessionToken } from "../lib/token-crypto.js";
import { isValidId } from "../lib/validation.js";
import {
  exchangeMetaAuthorizationCode,
  getMetaTokenMetadata,
  graphApiRequest,
} from "../meta/client.js";
import { saveInstagramAccount } from "../db/instagram-accounts.js";
import {
  authenticateSession,
  createSession,
  revokeSession,
} from "../db/sessions.js";
import {
  createCodeChallenge,
  isValidCodeChallenge,
  isValidCodeVerifier,
} from "./pkce.js";

// OAuth start/callback and one-time authorization-code exchange routes.
export async function handleAuthRoutes({
  request,
  env,
  url,
  pathname,
  method,
}) {
  // Meta 로그인 시작
  if (pathname === "/auth/meta/start" && method === "GET") {

    if (!env.META_REDIRECT_URI) {
      throw new Error("META_REDIRECT_URI is missing.");
    }

    if (
      env.APP_ENV !== "development" &&
      env.APP_ENV !== "production"
    ) {
      throw new Error("Invalid APP_ENV.");
    }

    const codeChallenge = url.searchParams.get("code_challenge");

    if (!isValidCodeChallenge(codeChallenge)) {
      return jsonResponse(
        {
          success: false,
          message: "Valid PKCE code_challenge is required.",
        },
        400
      );
    }

    if (!env.OAUTH_STATE) {
      throw new Error("OAUTH_STATE binding is missing.");
    }

    const statePrefix =
      env.APP_ENV === "development" ? "dev" : "prod";

    const state = `${statePrefix}:${crypto.randomUUID()}`;
    const now = Math.floor(Date.now() / 1000);

    const oauthState = {
      codeChallenge,
      createdAt: now,
    };

    await env.OAUTH_STATE.put(
      state,
      JSON.stringify(oauthState),
      {
        expirationTtl: 600,
      }
    );

    const loginUrl = new URL(
      "https://www.facebook.com/dialog/oauth"
    );

    loginUrl.searchParams.set("client_id", META_CLIENT_ID);
    loginUrl.searchParams.set("config_id", META_CONFIG_ID);
    loginUrl.searchParams.set("display", "popup");
    loginUrl.searchParams.set(
      "override_default_response_type",
      "true"
    );
    loginUrl.searchParams.set(
      "redirect_uri",
      env.META_REDIRECT_URI
    );
    loginUrl.searchParams.set("response_type", "code");
    loginUrl.searchParams.set("state", state);
    loginUrl.searchParams.set("prompt", "login");

    return Response.redirect(loginUrl.toString(), 302);
  }

  // Meta 로그인 콜백
  if (
    pathname === "/auth/meta/callback" &&
    method === "GET"
  ) {
    const state = url.searchParams.get("state");
    const expectedStatePrefix =
      env.APP_ENV === "development"
        ? "dev:"
        : env.APP_ENV === "production"
          ? "prod:"
          : null;

    if (
      !expectedStatePrefix ||
      typeof state !== "string" ||
      !state.startsWith(expectedStatePrefix)
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid OAuth state environment.",
        },
        400
      );
    }

    const code = url.searchParams.get("code");
    const oauthError = url.searchParams.get("error");
    const errorDescription =
      url.searchParams.get("error_description");

    if (!state) {
      return jsonResponse(
        {
          success: false,
          message: "State is missing.",
        },
        400
      );
    }

    if (!env.OAUTH_STATE || !env.DB) {
      return jsonResponse(
        {
          success: false,
          message: "Required bindings are missing.",
        },
        500
      );
    }

    // 1. OAuth state 조회
    const savedStateRaw =
      await env.OAUTH_STATE.get(state);

    if (!savedStateRaw) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid or expired state.",
        },
        400
      );
    }

    // State는 한 번만 사용
    await env.OAUTH_STATE.delete(state);

    let savedState;

    try {
      savedState = JSON.parse(savedStateRaw);
    } catch {
      return jsonResponse(
        {
          success: false,
          message: "Invalid OAuth state data.",
        },
        400
      );
    }

    if (
      !savedState ||
      !isValidCodeChallenge(savedState.codeChallenge)
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid PKCE challenge.",
        },
        400
      );
    }

    if (oauthError) {
      return jsonResponse(
        {
          success: false,
          message: "Meta authorization was denied.",
          error: oauthError,
          errorDescription,
        },
        400
      );
    }

    if (!code) {
      return jsonResponse(
        {
          success: false,
          message: "Authorization code is missing.",
        },
        400
      );
    }

    // 2. Authorization Code -> Access Token
    let tokenResult;

    try {
      tokenResult =
        await exchangeMetaAuthorizationCode(code, env);
    } catch (error) {
      console.error("META_TOKEN_EXCHANGE_FAILED", {
        status: error.status ?? null,
        code: error.code ?? null,
        subcode: error.subcode ?? null,
      });

      return jsonResponse(
        {
          success: false,
          message: "Failed to exchange Meta authorization code.",
        },
        502
      );
    }

    // 3. Token 유효성 및 만료 정보 조회
    let tokenMetadata;

    try {
      tokenMetadata = await getMetaTokenMetadata(
        tokenResult.access_token,
        env
      );
    } catch (error) {
      console.error(
        "META_TOKEN_METADATA_FAILED",
        error.message ?? String(error)
      );

      return jsonResponse(
        {
          success: false,
          message: "Failed to verify Meta Access Token.",
        },
        502
      );
    }

    // 4. Instagram 계정 조회
    let accountResult;

    try {
      accountResult = await graphApiRequest(
        "me/assigned_instagram_accounts?fields=id,username",
        {},
        tokenResult.access_token
      );
    } catch (error) {
      console.error("INSTAGRAM_ACCOUNT_LOOKUP_FAILED", {
        status: error.status ?? null,
        code: error.code ?? null,
        subcode: error.subcode ?? null,
      });

      return jsonResponse(
        {
          success: false,
          message: "Failed to retrieve assigned Instagram accounts.",
        },
        502
      );
    }

    const accounts = Array.isArray(accountResult.data)
      ? accountResult.data
      : [];

    // 현재 정책은 Healthagram 사용자당 Instagram 계정 하나
    if (accounts.length !== 1) {
      return jsonResponse(
        {
          success: false,
          message:
            accounts.length === 0
              ? "No assigned Instagram account was found."
              : "Multiple Instagram accounts were found. Account selection is required.",
          accountCount: accounts.length,
        },
        409
      );
    }

    const instagramAccount = accounts[0];

    if (
      !isValidId(instagramAccount.id) ||
      typeof instagramAccount.username !== "string" ||
      !instagramAccount.username.trim()
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid Instagram account information.",
        },
        502
      );
    }

    // 5. Instagram Access Token 암호화 및 D1 저장
    try {
      await saveInstagramAccount(env, {
        instagramUserId: instagramAccount.id,
        username: instagramAccount.username,
        accessToken: tokenResult.access_token,
        tokenExpiresAt: tokenMetadata.expiresAt,
        scopes: tokenMetadata.scopes,
      });
    } catch (error) {
      console.error(
        "INSTAGRAM_ACCOUNT_SAVE_FAILED",
        error.message ?? String(error)
      );

      return jsonResponse(
        {
          success: false,
          message: "Failed to save Instagram account.",
        },
        500
      );
    }

    // 6. 저장된 Healthagram user ID 조회
    const savedAccount = await env.DB.prepare(`
      SELECT user_id
      FROM instagram_accounts
      WHERE instagram_user_id = ?
      LIMIT 1
    `).bind(instagramAccount.id).first();

    if (!savedAccount?.user_id) {
      throw new Error(
        "Healthagram user was not found after account save."
      );
    }

    // 7. 일회용 인증 코드 생성
    const authCodeBytes =
      crypto.getRandomValues(new Uint8Array(32));

    const authCode = bytesToHex(authCodeBytes);
    const authCodeHash = await hashSessionToken(authCode);

    const now = Math.floor(Date.now() / 1000);
    const authCodeExpiresAt = now + 300;

    await env.DB.prepare(`
      INSERT INTO auth_codes (
        code_hash,
        user_id,
        device_name,
        code_challenge,
        expires_at,
        used_at,
        created_at
      )
      VALUES (?, ?, NULL, ?, ?, NULL, ?)
    `).bind(
      authCodeHash,
      savedAccount.user_id,
      savedState.codeChallenge,
      authCodeExpiresAt,
      now
    ).run();

    // 8. Android 앱으로 일회용 인증 코드 전달
    const deepLink = new URL(
      "healthagram://auth/callback"
    );

    deepLink.searchParams.set("code", authCode);

    return new Response(null, {
      status: 302,
      headers: {
        Location: deepLink.toString(),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  // 현재 로그인한 사용자의 세션 및 Instagram 계정 정보 조회
  if (
    pathname === "/auth/session/me" &&
    method === "GET"
  ) {
    if (!env.DB) {
      return jsonResponse(
        {
          success: false,
          message: "D1 binding is missing.",
        },
        500
      );
    }

    const session = await authenticateSession(
      request,
      env
    );

    if (!session) {
      return jsonResponse(
        {
          success: false,
          message: "Unauthorized.",
        },
        401
      );
    }

    return jsonResponse(
      {
        success: true,
        user: {
          userId: session.userId,
          instagramUserId: session.instagramUserId,
          username: session.username,
        },
      },
      200
    );
  }

  // 현재 기기의 Healthagram 세션 폐기 (로그아웃)
  if (
    pathname === "/auth/session/revoke" &&
    method === "POST"
  ) {
    if (!env.DB) {
      return jsonResponse(
        {
          success: false,
          message: "D1 binding is missing.",
        },
        500
      );
    }

    const authorization =
      request.headers.get("Authorization");

    if (!authorization?.startsWith("Bearer ")) {
      return jsonResponse(
        {
          success: false,
          message: "Unauthorized.",
        },
        401
      );
    }

    const sessionToken =
      authorization.slice(7).trim();

    if (!/^[a-f0-9]{64}$/.test(sessionToken)) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid session token.",
        },
        401
      );
    }

    const revoked = await revokeSession(
      env,
      sessionToken
    );

    if (!revoked) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid or already revoked session.",
        },
        401
      );
    }

    return jsonResponse(
      {
        success: true,
        message: "Session revoked.",
      },
      200
    );
  }

  // 일회용 OAuth 인증 코드를 Healthagram Session Token으로 교환
  if (
    pathname === "/auth/session/exchange" &&
    method === "POST"
  ) {
    if (!env.DB) {
      return jsonResponse(
        {
          success: false,
          message: "D1 binding is missing.",
        },
        500
      );
    }

    // 1. 요청 크기 제한
    const contentLength = Number(
      request.headers.get("Content-Length")
    );

    if (
      Number.isFinite(contentLength) &&
      contentLength > 4096
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Request body is too large.",
        },
        413
      );
    }

    // 2. 요청 데이터 파싱
    let body;

    try {
      body = await request.json();
    } catch {
      return jsonResponse(
        {
          success: false,
          message: "Invalid JSON body.",
        },
        400
      );
    }

    const code = body.code;
    const codeVerifier = body.codeVerifier;
    const deviceName = body.deviceName;

    if (
      typeof code !== "string" ||
      !/^[a-f0-9]{64}$/.test(code)
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid authorization code.",
        },
        400
      );
    }

    if (!isValidCodeVerifier(codeVerifier)) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid PKCE code_verifier.",
        },
        400
      );
    }

    if (
      deviceName !== undefined &&
      deviceName !== null &&
      (
        typeof deviceName !== "string" ||
        deviceName.length > 120
      )
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid device name.",
        },
        400
      );
    }

    // 3. 인증 코드 해시 계산
    const codeHash = await hashSessionToken(code);

    const now = Math.floor(Date.now() / 1000);

    // 4. D1에서 인증 코드 조회
    const authCode = await env.DB.prepare(`
      SELECT
        code_hash,
        user_id,
        code_challenge,
        expires_at,
        used_at
      FROM auth_codes
      WHERE code_hash = ?
      LIMIT 1
    `).bind(codeHash).first();

    if (
      !authCode ||
      authCode.used_at !== null ||
      authCode.expires_at <= now
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Authorization code is invalid, expired, or already used.",
        },
        401
      );
    }

    // 5. PKCE 검증
    const actualChallenge =
      await createCodeChallenge(codeVerifier);

    if (
      !isValidCodeChallenge(authCode.code_challenge) ||
      !safeCompare(
        actualChallenge,
        authCode.code_challenge
      )
    ) {
      return jsonResponse(
        {
          success: false,
          message: "PKCE verification failed.",
        },
        401
      );
    }

    // 6. 인증 코드를 원자적으로 소비
    // 동시에 요청이 들어와도 한 요청만 성공한다.
    const consumeResult = await env.DB.prepare(`
      UPDATE auth_codes
      SET used_at = ?
      WHERE code_hash = ?
        AND used_at IS NULL
        AND expires_at > ?
        AND code_challenge = ?
      RETURNING user_id
    `).bind(
      now,
      codeHash,
      now,
      actualChallenge
    ).all();

    const consumedCode =
      consumeResult.results?.[0];

    if (!consumedCode?.user_id) {
      return jsonResponse(
        {
          success: false,
          message: "Authorization code has already been consumed or expired.",
        },
        401
      );
    }

    // 7. Healthagram Session Token 생성
    try {
      const session = await createSession(env, {
        userId: consumedCode.user_id,
        deviceName:
          typeof deviceName === "string"
            ? deviceName
            : null,
      });

      // 8. Android에 Session Token 전달
      return jsonResponse(
        {
          success: true,
          tokenType: "Bearer",
          sessionToken: session.sessionToken,
          expiresAt: session.expiresAt,
        },
        201
      );
    } catch (error) {
      console.error(
        "SESSION_CREATION_FAILED",
        error.message ?? String(error)
      );

      return jsonResponse(
        {
          success: false,
          message: "Failed to create session. Please login again.",
        },
        500
      );
    }
  }

  return null;
}
