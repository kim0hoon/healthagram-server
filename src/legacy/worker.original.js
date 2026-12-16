
const META_CLIENT_ID = "2145674622749995";
const META_CONFIG_ID = "2021340082584449";
const META_REDIRECT_URI =
  "https://healthagram-auth.gns9460.workers.dev/auth/meta/callback";

const GRAPH_API_VERSION = "v26.0";
const IG_USER_ID = "17841449988686702";

const TEST_IMAGE_URL =
  "https://pub-3bd233533b154530a32e5ad69df81fa4.r2.dev/healthagram-test.png";

const MAX_IMAGE_SIZE = 8 * 1024 * 1024;
const MAX_CAPTION_LENGTH = 2200;
const JOB_TTL_SECONDS = 60 * 60 * 24;

const UPLOAD_PREFIX = "uploads/";
const JOB_PREFIX = "publish-job:";

// JSON 응답
function jsonResponse(data, status = 200) {
  return Response.json(data, { status });
}

// API Key 비교
function safeCompare(a, b) {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);

  if (aBytes.length !== bBytes.length) {
    return false;
  }

  let result = 0;

  for (let i = 0; i < aBytes.length; i++) {
    result |= aBytes[i] ^ bBytes[i];
  }

  return result === 0;
}

// Worker API 인증
function isAuthorized(request, env) {
  const apiKey = env.HEALTHAGRAM_API_KEY;

  if (!apiKey) return false;

  const authorization = request.headers.get("Authorization");

  if (!authorization?.startsWith("Bearer ")) {
    return false;
  }

  return safeCompare(authorization.slice(7), apiKey);
}

// 인증 실패 응답
function unauthorizedResponse() {
  return jsonResponse(
    {
      success: false,
      message: "Unauthorized.",
    },
    401
  );
}

// Meta Graph API 요청
async function graphApiRequest(path, options = {}, token) {
  const response = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${path}`,
    {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...options.headers,
      },
    }
  );

  const result = await response.json();

  if (!response.ok) {
    console.error("META_GRAPH_API_ERROR", result);

    throw {
      message:
        result.error?.message ?? "Meta Graph API request failed.",
      status: response.status,
      code: result.error?.code,
      subcode: result.error?.error_subcode,
    };
  }

  return result;
}


/**
 * Meta Authorization Code를 Access Token으로 교환한다.
 * META_APP_SECRET은 Worker Secret에서만 가져온다.
 */
async function exchangeMetaAuthorizationCode(code, env) {
  if (!env.META_APP_SECRET) {
    throw new Error("META_APP_SECRET is missing.");
  }

  const params = new URLSearchParams();

  params.set("client_id", META_CLIENT_ID);
  params.set("client_secret", env.META_APP_SECRET);
  params.set("redirect_uri", META_REDIRECT_URI);
  params.set("code", code);

  const endpoint = new URL(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/oauth/access_token`
  );

  endpoint.search = params.toString();

  const response = await fetch(endpoint.toString());

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error("Invalid response from Meta token endpoint.");
  }

  if (
    !response.ok ||
    typeof result.access_token !== "string"
  ) {
    throw {
      message:
        result.error?.message ?? "Meta token exchange failed.",
      status: response.status,
      code: result.error?.code,
      subcode: result.error?.error_subcode,
    };
  }

  return result;
}


/**
 * Meta Access Token의 유효성 및 만료 정보 조회
 */
async function getMetaTokenMetadata(accessToken, env) {
  if (!env.META_APP_SECRET) {
    throw new Error("META_APP_SECRET is missing.");
  }

  const appAccessToken =
    `${META_CLIENT_ID}|${env.META_APP_SECRET}`;

  const endpoint = new URL(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/debug_token`
  );

  endpoint.searchParams.set("input_token", accessToken);

  const response = await fetch(endpoint.toString(), {
    headers: {
      Authorization: `Bearer ${appAccessToken}`,
    },
  });

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error("Invalid Meta debug_token response.");
  }

  if (!response.ok || !result.data) {
    throw new Error(
      result.error?.message ??
      "Failed to retrieve Meta token metadata."
    );
  }

  const data = result.data;

  if (data.app_id !== META_CLIENT_ID) {
    throw new Error("Meta token belongs to another app.");
  }

  if (data.is_valid !== true) {
    throw new Error("Meta Access Token is invalid.");
  }

  return {
    expiresAt:
      Number.isSafeInteger(data.expires_at) &&
        data.expires_at > 0
        ? data.expires_at
        : null,

    scopes: Array.isArray(data.scopes)
      ? data.scopes.join(",")
      : null,
  };
}


// 공통 Meta API 오류 응답
function metaErrorResponse(error) {
  console.error("META_API_ERROR", error);

  return jsonResponse(
    {
      success: false,
      message: "Meta Graph API request failed.",
      error: error.message ?? String(error),
      code: error.code,
      subcode: error.subcode,
    },
    error.status ?? 500
  );
}

// ID 입력 검증
function isValidId(value) {
  return (
    typeof value === "string" &&
    /^[0-9]+$/.test(value)
  );
}

// 이미지 파일 검증
function isJpeg(bytes) {
  return (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

// R2 공개 URL 생성
function getPublicImageUrl(env, key) {
  const baseUrl = env.R2_PUBLIC_BASE_URL;

  if (!baseUrl) {
    throw new Error("R2_PUBLIC_BASE_URL is missing.");
  }

  return `${baseUrl.replace(/\/+$/, "")}/${key
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}

// 게시 작업 저장
async function savePublishJob(env, jobId, job) {
  if (!env.OAUTH_STATE) {
    throw new Error("OAUTH_STATE binding is missing.");
  }

  await env.OAUTH_STATE.put(
    `${JOB_PREFIX}${jobId}`,
    JSON.stringify(job),
    {
      expirationTtl: JOB_TTL_SECONDS,
    }
  );
}

// 게시 작업 조회
async function getPublishJob(env, jobId) {
  if (!env.OAUTH_STATE) {
    throw new Error("OAUTH_STATE binding is missing.");
  }

  const value = await env.OAUTH_STATE.get(
    `${JOB_PREFIX}${jobId}`
  );

  if (!value) return null;

  return JSON.parse(value);
}

// ============================================
// Instagram Access Token Encryption
// ============================================

// Base64 문자열을 Uint8Array로 변환
function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

// Uint8Array를 Base64 문자열로 변환
function bytesToBase64(bytes) {
  let binary = "";

  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary);
}

// AES-256-GCM 암호화 키 가져오기
async function getTokenEncryptionKey(env) {
  const secret = env.META_TOKEN_ENCRYPTION_KEY;

  if (!secret) {
    throw new Error("META_TOKEN_ENCRYPTION_KEY is missing.");
  }

  const rawKey = base64ToBytes(secret);

  if (rawKey.length !== 32) {
    throw new Error("Invalid token encryption key length.");
  }

  return crypto.subtle.importKey(
    "raw",
    rawKey,
    {
      name: "AES-GCM",
    },
    false,
    ["encrypt", "decrypt"]
  );
}

// Instagram Access Token 암호화
async function encryptAccessToken(accessToken, env) {
  if (typeof accessToken !== "string" || !accessToken) {
    throw new Error("Invalid Instagram access token.");
  }

  const key = await getTokenEncryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));

  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
    },
    key,
    new TextEncoder().encode(accessToken)
  );

  return {
    encrypted: bytesToBase64(new Uint8Array(encrypted)),
    iv: bytesToBase64(iv),
  };
}

// Instagram Access Token 복호화
async function decryptAccessToken(encrypted, iv, env) {
  if (
    typeof encrypted !== "string" ||
    typeof iv !== "string"
  ) {
    throw new Error("Invalid encrypted token data.");
  }

  const key = await getTokenEncryptionKey(env);

  const decrypted = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: base64ToBytes(iv),
    },
    key,
    base64ToBytes(encrypted)
  );

  return new TextDecoder().decode(decrypted);
}


// ============================================
// D1 Instagram Account Repository
// ============================================

// Instagram 계정 저장 또는 갱신
async function saveInstagramAccount(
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

// Instagram 계정의 Access Token 조회
async function getInstagramAccessToken(env, instagramUserId) {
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


// 세션 설정
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30일

// Uint8Array를 16진수 문자열로 변환
function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// SHA-256 해시 생성
async function hashSessionToken(token) {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", bytes);

  return bytesToHex(new Uint8Array(digest));
}

// Session Token 생성
function generateSessionToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return bytesToHex(bytes);
}

// 세션 생성
async function createSession(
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
async function authenticateSession(request, env) {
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
async function revokeSession(env, token) {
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
async function revokeAllSessions(env, userId) {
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


// 필수 환경 설정 확인
function hasPublishingBindings(env) {
  return !!(
    env.META_ACCESS_TOKEN &&
    env.HEALTHAGRAM_MEDIA &&
    env.R2_PUBLIC_BASE_URL &&
    env.OAUTH_STATE
  );
}

// AI 리뷰 요청 데이터 검증
const MAX_REVIEW_REQUEST_SIZE = 64 * 1024;
const MAX_REVIEW_SPLITS = 100;

// AI 리뷰에 함께 전달할 이전 러닝 기록의 최대 개수
const MAX_PREVIOUS_RECORD_COUNT = 5;

function isNullableFiniteNumber(
  value,
  min = 0,
  max = Number.MAX_SAFE_INTEGER
) {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "number" &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max)
  );
}

// 현재 기록과 동일한 ReviewRecord 구조로 이전 기록 검증
function isValidPreviousRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return false;
  }

  // 이전 기록은 구간별 데이터가 필요하지 않다.
  // splits가 생략된 경우 빈 배열로 정규화한다.
  const normalizedRecord = {
    ...record,
    splits: record.splits === undefined ? [] : record.splits,
  };

  // 동일한 ReviewRecord 구조를 검증하고
  // 이전 기록의 splits가 비어 있는지도 확인한다.
  return (
    isValidReviewRecord(normalizedRecord) &&
    normalizedRecord.splits.length === 0
  );
}

function isValidPreviousRecords(previousRecords) {
  return (
    Array.isArray(previousRecords) &&
    previousRecords.length <= MAX_PREVIOUS_RECORD_COUNT &&
    previousRecords.every(isValidPreviousRecord)
  );
}

function isValidReviewRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return false;
  }

  if (
    record.exerciseType !== undefined &&
    record.exerciseType !== null &&
    (typeof record.exerciseType !== "string" || record.exerciseType.length > 64)
  ) {
    return false;
  }

  if (!isNullableFiniteNumber(record.distanceMeters, 0, 1000000)) {
    return false;
  }

  if (
    record.durationSeconds !== undefined &&
    record.durationSeconds !== null &&
    (!Number.isSafeInteger(record.durationSeconds) ||
      record.durationSeconds < 0 ||
      record.durationSeconds > 864000)
  ) {
    return false;
  }

  const statistics = record.statistics;

  if (statistics !== undefined && statistics !== null) {
    if (!statistics || typeof statistics !== "object" || Array.isArray(statistics)) {
      return false;
    }

    const numericFields = [
      "averagePaceSecondsPerKm",
      "bestPaceSecondsPerKm",
      "averageHeartRateBpm",
      "maxHeartRateBpm",
      "minHeartRateBpm",
      "averageCadenceSpm",
      "maxCadenceSpm",
      "caloriesKcal",
      "elevationGainMeters",
    ];

    for (const field of numericFields) {
      if (!isNullableFiniteNumber(statistics[field], 0, 100000)) {
        return false;
      }
    }

    for (const field of [
      "averageHeartRateBpm",
      "maxHeartRateBpm",
      "minHeartRateBpm",
    ]) {
      if (statistics[field] !== null && statistics[field] > 300) {
        return false;
      }
    }

    for (const field of ["averageCadenceSpm", "maxCadenceSpm"]) {
      if (statistics[field] !== null && statistics[field] > 400) {
        return false;
      }
    }
  }

  if (!Array.isArray(record.splits) || record.splits.length > MAX_REVIEW_SPLITS) {
    return false;
  }

  for (const split of record.splits) {
    if (!split || typeof split !== "object" || Array.isArray(split)) {
      return false;
    }

    if (
      split.splitNumber !== undefined &&
      split.splitNumber !== null &&
      (!Number.isSafeInteger(split.splitNumber) ||
        split.splitNumber < 1 ||
        split.splitNumber > 1000)
    ) {
      return false;
    }

    if (!isNullableFiniteNumber(split.distanceMeters, 0, 1000000)) {
      return false;
    }

    if (
      split.durationSeconds !== undefined &&
      split.durationSeconds !== null &&
      (!Number.isSafeInteger(split.durationSeconds) ||
        split.durationSeconds < 0 ||
        split.durationSeconds > 864000)
    ) {
      return false;
    }

    if (!isNullableFiniteNumber(split.averagePaceSecondsPerKm, 0, 86400)) {
      return false;
    }

    if (!isNullableFiniteNumber(split.averageHeartRateBpm, 0, 300)) {
      return false;
    }
  }

  return true;
}

// OpenAI Responses API를 이용한 AI 리뷰 생성
async function generateAiReview(record, previousRecords, env) {
  if (!env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is missing.");
  }

  if (!env.OPENAI_MODEL) {
    throw new Error("OPENAI_MODEL is missing.");
  }

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      model: env.OPENAI_MODEL,
      instructions: [
        "당신은 러닝 데이터를 분석하고 자연스러운 한국어 리뷰를 작성하는 러닝 코치입니다.",
        "currentRecord는 이번 리뷰의 분석 대상이고 previousRecords는 과거 러닝 기록입니다.",
        "previousRecords는 최신 기록부터 과거 기록 순서로 정렬되어 있습니다.",
        "날짜와 시간 간격 정보는 제공되지 않으므로 구체적인 날짜나 경과 기간을 추측하지 마세요.",
        "리뷰의 중심은 반드시 currentRecord에 두고, previousRecords는 변화와 추세를 해석하는 참고 자료로 사용하세요.",
        "과거 기록이 제공되면 현재 기록과 거리 및 운동 조건이 비슷한 기록을 우선 비교하세요.",
        "거리가 크게 다른 기록의 페이스나 심박수를 단순 비교해 향상 또는 저하라고 단정하지 마세요.",
        "이전 기록이 적거나 비교 조건이 적절하지 않으면 추세를 단정하지 말고 현재 기록만 분석하세요.",
        "입력된 수치를 그대로 나열하지 말고, 의미 있는 변화와 지표 사이의 관계를 선택해 설명하세요.",
        "currentRecord의 splits가 있으면 구간별 페이스 변화와 일관성을 살펴보세요.",
        "previousRecords에는 splits가 제공되지 않으므로 과거 구간별 페이스를 추측하거나 비교하지 마세요.",
        "심박수와 케이던스는 제공된 데이터 범위 안에서만 신중하게 해석하세요.",
        "null이거나 누락된 데이터는 추측하거나 임의로 보완하지 마세요.",
        "거리, 시간, 페이스 등 입력으로 제공된 수치를 임의로 다시 계산하거나 변경하지 마세요.",
        "데이터만으로 인과관계를 단정하거나 의학적 진단을 하지 마세요.",
        "근거가 부족한 칭찬, 개선점, 다음 목표를 억지로 만들지 마세요.",
        "모든 과거 기록을 하나씩 나열하지 말고 리뷰에 필요한 비교만 선별하세요.",
        "자연스러운 한국어로 2~5문장 정도의 구체적인 분석 리뷰 한 개를 작성하세요.",
      ].join("\n"),
      input: JSON.stringify({
        currentRecord: record,
        previousRecords,
      }),
      max_output_tokens: 500,
      text: {
        format: {
          type: "json_schema",
          name: "ai_running_review",
          strict: true,
          schema: {
            type: "object",
            properties: {
              review: {
                type: "string",
              },
            },
            required: ["review"],
            additionalProperties: false,
          },
        },
      },
    }),
  });

  let result;

  try {
    result = await response.json();
  } catch {
    throw new Error("Invalid response from OpenAI API.");
  }

  if (!response.ok) {
    console.error("OPENAI_API_ERROR", {
      status: response.status,
      error: result.error?.message ?? "Unknown OpenAI API error.",
      code: result.error?.code,
    });
    throw new Error("OpenAI API request failed.");
  }

  if (result.status === "incomplete") {
    console.error("OPENAI_INCOMPLETE_RESPONSE", result.incomplete_details);
    throw new Error("OpenAI response is incomplete.");
  }

  const contentItems = (result.output ?? [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? []);

  const refusal = contentItems.find((item) => item.type === "refusal");

  if (refusal) {
    throw new Error("AI review request was refused.");
  }

  const outputText = contentItems.find(
    (item) => item.type === "output_text"
  )?.text;

  if (typeof outputText !== "string" || !outputText.trim()) {
    throw new Error("AI review output is empty.");
  }

  let parsedOutput;

  try {
    parsedOutput = JSON.parse(outputText);
  } catch {
    throw new Error("AI review output is not valid JSON.");
  }

  if (
    !parsedOutput ||
    typeof parsedOutput.review !== "string" ||
    !parsedOutput.review.trim()
  ) {
    throw new Error("AI review output does not contain a valid review.");
  }

  return parsedOutput.review.trim();
}

// AI 리뷰 생성 API
async function handleAiReviewRequest(request, env) {
  const contentLength = Number(request.headers.get("Content-Length"));

  if (
    Number.isFinite(contentLength) &&
    contentLength > MAX_REVIEW_REQUEST_SIZE
  ) {
    return jsonResponse(
      {
        success: false,
        message: "Request body is too large.",
      },
      413
    );
  }

  let rawBody;

  try {
    rawBody = await request.text();
  } catch {
    return jsonResponse(
      {
        success: false,
        message: "Unable to read request body.",
      },
      400
    );
  }

  if (new TextEncoder().encode(rawBody).length > MAX_REVIEW_REQUEST_SIZE) {
    return jsonResponse(
      {
        success: false,
        message: "Request body is too large.",
      },
      413
    );
  }

  let body;

  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse(
      {
        success: false,
        message: "Invalid JSON body.",
      },
      400
    );
  }

  if (
    !body ||
    typeof body !== "object" ||
    body.schemaVersion !== 1 ||
    !isValidReviewRecord(body.record) ||
    (body.previousRecords !== undefined &&
      !isValidPreviousRecords(body.previousRecords))
  ) {
    return jsonResponse(
      {
        success: false,
        message: "Invalid review request.",
      },
      400
    );
  }

  try {
    const previousRecords = body.previousRecords ?? [];
    const review = await generateAiReview(
      body.record,
      previousRecords,
      env
    );

    return jsonResponse({ review });
  } catch (error) {
    console.error("AI_REVIEW_ERROR", error);

    return jsonResponse(
      {
        success: false,
        message: "AI review generation failed.",
      },
      502
    );
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    const pathname = url.pathname;

    try {
      // Worker 상태 확인
      if (pathname === "/" && method === "GET") {
        return new Response(
          "Healthagram Auth Worker is running!"
        );
      }

      // 인증이 필요한 경로
      const protectedPaths = [
        "/debug/bindings",
        "/debug/instagram-account",
        "/debug/publishing-limit",
        "/debug/create-media",
        "/debug/media-status",
        "/debug/publish",
        "/api/media",
        "/api/publish",
        "/api/reviews",
      ];

      const isPublishJobPath =
        pathname.startsWith("/api/publish/");

      const isProtected =
        protectedPaths.includes(pathname) ||
        isPublishJobPath;

      if (isProtected && !isAuthorized(request, env)) {
        return unauthorizedResponse();
      }

      // 바인딩 확인
      if (pathname === "/debug/bindings" && method === "GET") {
        return jsonResponse({
          success: true,
          hasOAuthState: !!env.OAUTH_STATE,
          hasMetaToken: !!env.META_ACCESS_TOKEN,
          hasApiKey: !!env.HEALTHAGRAM_API_KEY,
          hasR2Bucket: !!env.HEALTHAGRAM_MEDIA,
          hasR2PublicBaseUrl: !!env.R2_PUBLIC_BASE_URL,
        });
      }

      // PKCE Code Challenge 검증
      function isValidCodeChallenge(value) {
        return (
          typeof value === "string" &&
          /^[A-Za-z0-9_-]{43}$/.test(value)
        );
      }


      function isValidCodeVerifier(value) {
        return (
          typeof value === "string" &&
          /^[A-Za-z0-9._~-]{43,128}$/.test(value)
        );
      }

      // Android의 code_verifier로부터 S256 challenge 생성
      async function createCodeChallenge(codeVerifier) {
        const bytes = new TextEncoder().encode(codeVerifier);

        const digest = await crypto.subtle.digest(
          "SHA-256",
          bytes
        );

        const base64 = btoa(
          String.fromCharCode(...new Uint8Array(digest))
        );

        return base64
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/g, "");
      }


      // Meta 로그인 시작
      if (pathname === "/auth/meta/start" && method === "GET") {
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

        const state = crypto.randomUUID();
        const now = Math.floor(Date.now() / 1000);

        // OAuth 요청 상태와 PKCE challenge 저장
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
          META_REDIRECT_URI
        );
        loginUrl.searchParams.set("response_type", "code");
        loginUrl.searchParams.set("state", state);
        loginUrl.searchParams.set("prompt", "login");

        return Response.redirect(loginUrl.toString(), 302);
      }


      // Instagram 계정 조회
      if (
        pathname === "/debug/instagram-account" &&
        method === "GET"
      ) {
        if (!env.META_ACCESS_TOKEN) {
          return jsonResponse(
            {
              success: false,
              message: "META_ACCESS_TOKEN secret is missing.",
            },
            500
          );
        }

        const result = await graphApiRequest(
          "me/assigned_instagram_accounts?fields=id,username",
          {},
          env.META_ACCESS_TOKEN
        );

        return jsonResponse({
          success: true,
          accounts: result.data ?? [],
        });
      }

      // Instagram 게시 한도 확인
      if (
        pathname === "/debug/publishing-limit" &&
        method === "GET"
      ) {
        const result = await graphApiRequest(
          `${IG_USER_ID}/content_publishing_limit`,
          {},
          env.META_ACCESS_TOKEN
        );

        return jsonResponse({
          success: true,
          publishingLimit: result.data ?? [],
        });
      }

      // 테스트용 미디어 컨테이너 생성
      if (
        pathname === "/debug/create-media" &&
        method === "POST"
      ) {
        let body = {};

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

        const caption =
          typeof body.caption === "string"
            ? body.caption.slice(0, MAX_CAPTION_LENGTH)
            : "Healthagram Instagram publishing test";

        const formData = new URLSearchParams();

        formData.set("image_url", TEST_IMAGE_URL);
        formData.set("caption", caption);

        const result = await graphApiRequest(
          `${IG_USER_ID}/media`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: formData.toString(),
          },
          env.META_ACCESS_TOKEN
        );

        return jsonResponse({
          success: true,
          message: "Media container created.",
          creationId: result.id,
        });
      }

      // 테스트용 미디어 처리 상태 확인
      if (
        pathname === "/debug/media-status" &&
        method === "GET"
      ) {
        const creationId = url.searchParams.get("creation_id");

        if (!isValidId(creationId)) {
          return jsonResponse(
            {
              success: false,
              message: "Valid creation_id is required.",
            },
            400
          );
        }

        const result = await graphApiRequest(
          `${creationId}?fields=status_code,status`,
          {},
          env.META_ACCESS_TOKEN
        );

        return jsonResponse({
          success: true,
          creationId,
          statusCode: result.status_code,
          status: result.status,
        });
      }

      // 테스트용 Instagram 피드 게시
      if (
        pathname === "/debug/publish" &&
        method === "POST"
      ) {
        let body = {};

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

        const creationId = body.creation_id;

        if (!isValidId(creationId)) {
          return jsonResponse(
            {
              success: false,
              message: "Valid creation_id is required.",
            },
            400
          );
        }

        const statusResult = await graphApiRequest(
          `${creationId}?fields=status_code,status`,
          {},
          env.META_ACCESS_TOKEN
        );

        if (statusResult.status_code !== "FINISHED") {
          return jsonResponse(
            {
              success: false,
              message: "Media container is not ready to publish.",
              statusCode: statusResult.status_code,
              status: statusResult.status,
            },
            409
          );
        }

        const formData = new URLSearchParams();
        formData.set("creation_id", creationId);

        const result = await graphApiRequest(
          `${IG_USER_ID}/media_publish`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: formData.toString(),
          },
          env.META_ACCESS_TOKEN
        );

        return jsonResponse({
          success: true,
          message: "Instagram post published.",
          mediaId: result.id,
        });
      }

      // AI 리뷰 생성
      if (pathname === "/api/reviews" && method === "POST") {
        return await handleAiReviewRequest(request, env);
      }

      // 실제 앱용 이미지 업로드
      if (pathname === "/api/media" && method === "POST") {
        if (!env.HEALTHAGRAM_MEDIA) {
          return jsonResponse(
            {
              success: false,
              message: "HEALTHAGRAM_MEDIA R2 binding is missing.",
            },
            500
          );
        }

        if (!env.R2_PUBLIC_BASE_URL) {
          return jsonResponse(
            {
              success: false,
              message: "R2_PUBLIC_BASE_URL is missing.",
            },
            500
          );
        }

        const contentType = request.headers
          .get("Content-Type")
          ?.split(";")[0]
          .trim()
          .toLowerCase();

        if (contentType !== "image/jpeg") {
          return jsonResponse(
            {
              success: false,
              message: "Only image/jpeg is supported.",
            },
            415
          );
        }

        const contentLength = Number(
          request.headers.get("Content-Length")
        );

        if (
          !Number.isFinite(contentLength) ||
          contentLength <= 0 ||
          contentLength > MAX_IMAGE_SIZE
        ) {
          return jsonResponse(
            {
              success: false,
              message: "Image size must be between 1 byte and 8 MB.",
            },
            413
          );
        }

        const bytes = new Uint8Array(
          await request.arrayBuffer()
        );

        if (
          bytes.length !== contentLength ||
          bytes.length > MAX_IMAGE_SIZE
        ) {
          return jsonResponse(
            {
              success: false,
              message: "Invalid image size.",
            },
            400
          );
        }

        if (!isJpeg(bytes)) {
          return jsonResponse(
            {
              success: false,
              message: "Invalid JPEG image.",
            },
            415
          );
        }

        const mediaId = crypto.randomUUID();
        const key = `${UPLOAD_PREFIX}${mediaId}.jpg`;

        await env.HEALTHAGRAM_MEDIA.put(key, bytes, {
          httpMetadata: {
            contentType: "image/jpeg",
            cacheControl: "public, max-age=31536000, immutable",
          },
          customMetadata: {
            mediaId,
            uploadedAt: new Date().toISOString(),
          },
        });

        const imageUrl = getPublicImageUrl(env, key);

        return jsonResponse(
          {
            success: true,
            message: "Image uploaded successfully.",
            mediaId,
            objectKey: key,
            imageUrl,
            size: bytes.length,
          },
          201
        );
      }

      // 실제 앱용 Instagram 미디어 컨테이너 생성
      if (pathname === "/api/publish" && method === "POST") {
        if (!hasPublishingBindings(env)) {
          return jsonResponse(
            {
              success: false,
              message: "Publishing bindings are missing.",
            },
            500
          );
        }

        let body = {};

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

        const objectKey = body.objectKey;
        const caption =
          typeof body.caption === "string"
            ? body.caption.slice(0, MAX_CAPTION_LENGTH)
            : "";

        if (
          typeof objectKey !== "string" ||
          !objectKey.startsWith(UPLOAD_PREFIX) ||
          objectKey.includes("..") ||
          !objectKey.endsWith(".jpg")
        ) {
          return jsonResponse(
            {
              success: false,
              message: "Invalid objectKey.",
            },
            400
          );
        }

        const object = await env.HEALTHAGRAM_MEDIA.head(
          objectKey
        );

        if (!object) {
          return jsonResponse(
            {
              success: false,
              message: "Uploaded image not found.",
            },
            404
          );
        }

        if (
          object.httpMetadata?.contentType !== "image/jpeg" ||
          object.size > MAX_IMAGE_SIZE
        ) {
          return jsonResponse(
            {
              success: false,
              message: "Uploaded image is invalid.",
            },
            415
          );
        }

        const imageUrl = getPublicImageUrl(
          env,
          objectKey
        );

        const formData = new URLSearchParams();
        formData.set("image_url", imageUrl);
        formData.set("caption", caption);

        const result = await graphApiRequest(
          `${IG_USER_ID}/media`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: formData.toString(),
          },
          env.META_ACCESS_TOKEN
        );

        const jobId = crypto.randomUUID();

        const job = {
          jobId,
          objectKey,
          creationId: result.id,
          status: "PROCESSING",
          createdAt: new Date().toISOString(),
          mediaId: null,
        };

        await savePublishJob(env, jobId, job);

        return jsonResponse(
          {
            success: true,
            message: "Instagram media container created.",
            jobId,
            creationId: result.id,
            status: job.status,
          },
          201
        );
      }

      // 실제 앱용 게시 작업 상태 확인
      const publishStatusMatch = pathname.match(
        /^\/api\/publish\/([0-9a-f-]{36})$/
      );

      if (
        publishStatusMatch &&
        method === "GET"
      ) {
        const jobId = publishStatusMatch[1];
        const job = await getPublishJob(env, jobId);

        if (!job) {
          return jsonResponse(
            {
              success: false,
              message: "Publish job not found or expired.",
            },
            404
          );
        }

        if (
          job.status === "PUBLISHED" ||
          job.status === "FAILED"
        ) {
          return jsonResponse({
            success: true,
            jobId,
            status: job.status,
            mediaId: job.mediaId,
          });
        }

        const result = await graphApiRequest(
          `${job.creationId}?fields=status_code,status`,
          {},
          env.META_ACCESS_TOKEN
        );

        job.status = result.status_code ?? "UNKNOWN";
        job.metaStatus = result.status ?? null;
        job.updatedAt = new Date().toISOString();

        await savePublishJob(env, jobId, job);

        return jsonResponse({
          success: true,
          jobId,
          creationId: job.creationId,
          status: job.status,
          metaStatus: job.metaStatus,
        });
      }

      // 실제 앱용 Instagram 게시 확정
      const publishCommitMatch = pathname.match(
        /^\/api\/publish\/([0-9a-f-]{36})\/commit$/
      );

      if (
        publishCommitMatch &&
        method === "POST"
      ) {
        const jobId = publishCommitMatch[1];
        const job = await getPublishJob(env, jobId);

        if (!job) {
          return jsonResponse(
            {
              success: false,
              message: "Publish job not found or expired.",
            },
            404
          );
        }

        if (job.status === "PUBLISHED") {
          return jsonResponse({
            success: true,
            message: "This job has already been published.",
            jobId,
            mediaId: job.mediaId,
          });
        }

        if (job.status === "PUBLISHING") {
          return jsonResponse(
            {
              success: false,
              message: "Publishing is already in progress.",
            },
            409
          );
        }

        const statusResult = await graphApiRequest(
          `${job.creationId}?fields=status_code,status`,
          {},
          env.META_ACCESS_TOKEN
        );

        if (statusResult.status_code !== "FINISHED") {
          return jsonResponse(
            {
              success: false,
              message: "Media container is not ready to publish.",
              status: statusResult.status_code,
              metaStatus: statusResult.status,
            },
            409
          );
        }

        // 게시 요청 전에 상태 저장
        job.status = "PUBLISHING";
        job.updatedAt = new Date().toISOString();

        await savePublishJob(env, jobId, job);

        try {
          const formData = new URLSearchParams();
          formData.set("creation_id", job.creationId);

          const result = await graphApiRequest(
            `${IG_USER_ID}/media_publish`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/x-www-form-urlencoded",
              },
              body: formData.toString(),
            },
            env.META_ACCESS_TOKEN
          );

          job.status = "PUBLISHED";
          job.mediaId = result.id;
          job.publishedAt = new Date().toISOString();

          await savePublishJob(env, jobId, job);

          return jsonResponse({
            success: true,
            message: "Instagram post published.",
            jobId,
            mediaId: result.id,
          });
        } catch (error) {
          // 네트워크 오류 시 게시 여부가 불명확할 수 있으므로
          // 자동 재시도하지 않고 PUBLISHING 상태를 유지한다.
          console.error("PUBLISH_COMMIT_ERROR", error);

          return jsonResponse(
            {
              success: false,
              message: "Publishing result is uncertain. Do not retry automatically.",
              jobId,
            },
            502
          );
        }
      }



      // Meta 로그인 콜백
      if (
        pathname === "/auth/meta/callback" &&
        method === "GET"
      ) {
        const state = url.searchParams.get("state");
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


      return new Response("Not Found", { status: 404 });
    } catch (error) {
      console.error("WORKER_ERROR", error);

      return jsonResponse(
        {
          success: false,
          message: "Internal Worker error.",
          error:
            error instanceof Error
              ? error.message
              : String(error),
        },
        500
      );
    }
  },
};
