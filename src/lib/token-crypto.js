// Cryptographic helpers for encrypted Instagram tokens and opaque codes.
export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

// Uint8Array를 Base64 문자열로 변환
export function bytesToBase64(bytes) {
  let binary = "";

  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary);
}

// AES-256-GCM 암호화 키 가져오기
export async function getTokenEncryptionKey(env) {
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
export async function encryptAccessToken(accessToken, env) {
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
export async function decryptAccessToken(encrypted, iv, env) {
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

// Opaque session and authorization-code helpers.
export function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// SHA-256 해시 생성
export async function hashSessionToken(token) {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", bytes);

  return bytesToHex(new Uint8Array(digest));
}

// Session Token 생성
export function generateSessionToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return bytesToHex(bytes);
}
