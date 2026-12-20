
import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";

import { handleAuthRoutes } from "../src/auth/routes.js";

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const META_REDIRECT_URI =
  "https://healthagram-auth.gns9460.workers.dev/auth/meta/callback";

const CODE_CHALLENGE = "A".repeat(43);

function createOAuthStateStore() {
  const values = new Map();
  const operations = [];

  return {
    values,
    operations,

    async put(key, value, options) {
      values.set(key, value);
      operations.push({ type: "put", key, value, options });
    },

    async get(key) {
      operations.push({ type: "get", key });
      return values.get(key) ?? null;
    },

    async delete(key) {
      operations.push({ type: "delete", key });
      values.delete(key);
    },
  };
}

function createContext({
  appEnv = "development",
  pathname = "/auth/meta/start",
  method = "GET",
  search = `?code_challenge=${CODE_CHALLENGE}`,
  oauthState = createOAuthStateStore(),
} = {}) {
  const url = new URL(
    `https://worker.example.test${pathname}${search}`
  );

  return {
    request: new Request(url),
    env: {
      APP_ENV: appEnv,
      META_REDIRECT_URI,
      OAUTH_STATE: oauthState,
    },
    url,
    pathname,
    method,
    oauthState,
  };
}

test("creates a dev-prefixed state for development OAuth", async () => {
  const context = createContext({
    appEnv: "development",
  });

  const response = await handleAuthRoutes(context);

  assert.equal(response.status, 302);

  const loginUrl = new URL(response.headers.get("Location"));

  const state = loginUrl.searchParams.get("state");

  assert.match(state, /^dev:[0-9a-f-]{36}$/);
  assert.equal(
    loginUrl.searchParams.get("redirect_uri"),
    META_REDIRECT_URI
  );

  assert.equal(context.oauthState.values.has(state), true);

  const savedState = JSON.parse(
    context.oauthState.values.get(state)
  );

  assert.equal(savedState.codeChallenge, CODE_CHALLENGE);
  assert.equal(typeof savedState.createdAt, "number");

  const putOperation = context.oauthState.operations.find(
    (operation) => operation.type === "put"
  );

  assert.equal(putOperation.options.expirationTtl, 600);
});

test("creates a prod-prefixed state for production OAuth", async () => {
  const context = createContext({
    appEnv: "production",
  });

  const response = await handleAuthRoutes(context);

  assert.equal(response.status, 302);

  const loginUrl = new URL(response.headers.get("Location"));

  const state = loginUrl.searchParams.get("state");

  assert.match(state, /^prod:[0-9a-f-]{36}$/);
  assert.equal(
    loginUrl.searchParams.get("redirect_uri"),
    META_REDIRECT_URI
  );

  assert.equal(context.oauthState.values.has(state), true);
});

test("rejects production state in development callback", async () => {
  const context = createContext({
    appEnv: "development",
    pathname: "/auth/meta/callback",
    search: "?state=prod%3Atest-state&code=test-code",
  });

  const response = await handleAuthRoutes(context);
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
  assert.equal(
    body.message,
    "Invalid OAuth state environment."
  );

  assert.equal(context.oauthState.operations.length, 0);
});

test("rejects development state in production callback", async () => {
  const context = createContext({
    appEnv: "production",
    pathname: "/auth/meta/callback",
    search: "?state=dev%3Atest-state&code=test-code",
  });

  const response = await handleAuthRoutes(context);
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
  assert.equal(
    body.message,
    "Invalid OAuth state environment."
  );

  assert.equal(context.oauthState.operations.length, 0);
});

test("rejects OAuth callback when APP_ENV is invalid", async () => {
  const context = createContext({
    appEnv: "staging",
    pathname: "/auth/meta/callback",
    search: "?state=dev%3Atest-state&code=test-code",
  });

  const response = await handleAuthRoutes(context);
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
  assert.equal(
    body.message,
    "Invalid OAuth state environment."
  );
});

test("rejects OAuth start when PKCE challenge is invalid", async () => {
  const context = createContext({
    search: "?code_challenge=invalid",
  });

  const response = await handleAuthRoutes(context);
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
  assert.match(body.message, /code_challenge/i);

  assert.equal(context.oauthState.operations.length, 0);
});
