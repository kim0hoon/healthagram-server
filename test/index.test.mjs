
import test from "node:test";
import assert from "node:assert/strict";

import worker from "../src/index.js";

const DEV_CALLBACK_URL =
  "https://healthagram-auth-dev.gns9460.workers.dev/auth/meta/callback";

function createEnvironment(appEnv) {
  return {
    APP_ENV: appEnv,
    META_REDIRECT_URI:
      "https://healthagram-auth.gns9460.workers.dev/auth/meta/callback",

    OAUTH_STATE: {
      async get() {
        return null;
      },

      async delete() {},
    },

    DB: {},
  };
}

test("forwards development OAuth callback to Dev Worker", async () => {
  const callbackUrl = new URL(
    "https://healthagram-auth.gns9460.workers.dev/auth/meta/callback"
  );

  callbackUrl.searchParams.set("code", "test-authorization-code");
  callbackUrl.searchParams.set("state", "dev:test-state");
  callbackUrl.searchParams.set("extra", "preserved-value");

  const request = new Request(callbackUrl);

  const response = await worker.fetch(
    request,
    createEnvironment("production")
  );

  assert.equal(response.status, 302);

  const location = response.headers.get("Location");

  assert.ok(location);

  const forwardedUrl = new URL(location);

  assert.equal(
    forwardedUrl.origin + forwardedUrl.pathname,
    DEV_CALLBACK_URL
  );

  assert.equal(
    forwardedUrl.searchParams.get("code"),
    "test-authorization-code"
  );

  assert.equal(
    forwardedUrl.searchParams.get("state"),
    "dev:test-state"
  );

  assert.equal(
    forwardedUrl.searchParams.get("extra"),
    "preserved-value"
  );
});

test("does not forward production OAuth callback to Dev Worker", async () => {
  const request = new Request(
    "https://healthagram-auth.gns9460.workers.dev/auth/meta/callback?code=test-code&state=prod%3Atest-state"
  );

  const response = await worker.fetch(
    request,
    createEnvironment("production")
  );

  // Production state는 Production Worker가 직접 처리한다.
  // 테스트 환경에는 저장된 state가 없으므로 400을 반환한다.
  assert.equal(response.status, 400);

  const body = await response.json();

  assert.equal(body.success, false);
  assert.equal(body.message, "Invalid or expired state.");
});

test("does not forward development callback when running in Dev Worker", async () => {
  const request = new Request(
    "https://healthagram-auth-dev.gns9460.workers.dev/auth/meta/callback?code=test-code&state=dev%3Atest-state"
  );

  const response = await worker.fetch(
    request,
    createEnvironment("development")
  );

  // Dev Worker가 직접 callback을 처리한다.
  // 테스트 KV에 state가 없으므로 400을 반환한다.
  assert.equal(response.status, 400);

  const body = await response.json();

  assert.equal(body.success, false);
  assert.equal(body.message, "Invalid or expired state.");
});
