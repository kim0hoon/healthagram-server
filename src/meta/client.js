
import {
  GRAPH_API_VERSION,
  META_CLIENT_ID,
} from "../config.js";
import { jsonResponse } from "../lib/http.js";

// Meta Graph API client and OAuth token operations.
export async function graphApiRequest(path, options = {}, token) {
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

export async function exchangeMetaAuthorizationCode(code, env) {
  if (!env.META_APP_SECRET) {
    throw new Error("META_APP_SECRET is missing.");
  }

  if (!env.META_REDIRECT_URI) {
    throw new Error("META_REDIRECT_URI is missing.");
  }

  const params = new URLSearchParams();

  params.set("client_id", META_CLIENT_ID);
  params.set("client_secret", env.META_APP_SECRET);
  params.set("redirect_uri", env.META_REDIRECT_URI);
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

export async function getMetaTokenMetadata(accessToken, env) {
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

export function metaErrorResponse(error) {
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
