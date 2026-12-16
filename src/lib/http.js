// Shared HTTP response and API-key authentication helpers.
export function jsonResponse(data, status = 200) {
  return Response.json(data, { status });
}

export function safeCompare(a, b) {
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

export function isAuthorized(request, env) {
  const apiKey = env.HEALTHAGRAM_API_KEY;

  if (!apiKey) return false;

  const authorization = request.headers.get("Authorization");

  if (!authorization?.startsWith("Bearer ")) {
    return false;
  }

  return safeCompare(authorization.slice(7), apiKey);
}

export function unauthorizedResponse() {
  return jsonResponse(
    {
      success: false,
      message: "Unauthorized.",
    },
    401
  );
}
