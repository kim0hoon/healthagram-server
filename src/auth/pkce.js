// PKCE S256 validation and challenge generation.
export function isValidCodeChallenge(value) {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(value)
  );
}

export function isValidCodeVerifier(value) {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9._~-]{43,128}$/.test(value)
  );
}

export async function createCodeChallenge(codeVerifier) {
  const bytes = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest("SHA-256", bytes);

  const base64 = btoa(
    String.fromCharCode(...new Uint8Array(digest))
  );

  return base64
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
