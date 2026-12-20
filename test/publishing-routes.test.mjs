import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, webcrypto } from "node:crypto";

import { handlePublishingRoutes } from "../src/instagram/publishing-routes.js";
import { encryptAccessToken } from "../src/lib/token-crypto.js";
import { MAX_CAPTION_LENGTH } from "../src/config.js";

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const USER_ID = "local-test-user";
const OTHER_USER_ID = "other-test-user";
const INSTAGRAM_USER_ID = "123456789";
const CREATION_ID = "test-creation-id";
const MEDIA_ID = "test-published-media-id";
const ACCESS_TOKEN = "local-mock-access-token";
const OBJECT_KEY = "uploads/local-test.jpg";
const CAPTION = "Healthagram integration test";

function createSession(overrides = {}) {
  return {
    sessionId: randomUUID(),
    userId: USER_ID,
    instagramUserId: INSTAGRAM_USER_ID,
    username: "local-test",
    ...overrides,
  };
}

async function createTestEnvironment({
  image = {
    size: 1024,
    httpMetadata: { contentType: "image/jpeg" },
    customMetadata: {
      ownerUserId: USER_ID,
      instagramUserId: INSTAGRAM_USER_ID,
    },
  },
  tokenExists = true,
  missingBinding = null,
  appEnv = "production",
  instagramPublishEnabled = "true",
} = {}) {
  const encryptionKey = randomBytes(32).toString("base64");
  const env = {
    APP_ENV: appEnv,
    INSTAGRAM_PUBLISH_ENABLED: instagramPublishEnabled,
    META_TOKEN_ENCRYPTION_KEY: encryptionKey,
    R2_PUBLIC_BASE_URL: "https://images.example.test",
    HEALTHAGRAM_MEDIA: {
      async head(key) {
        assert.equal(key, OBJECT_KEY);
        return image;
      },
    },
    DB: {
      prepare() {
        return {
          bind(instagramUserId) {
            assert.equal(instagramUserId, INSTAGRAM_USER_ID);
            return {
              async first() {
                if (!tokenExists) return null;
                const encrypted = await encryptAccessToken(
                  ACCESS_TOKEN,
                  env
                );
                return {
                  access_token_encrypted: encrypted.encrypted,
                  access_token_iv: encrypted.iv,
                };
              },
            };
          },
        };
      },
    },
  };

  if (missingBinding) {
    delete env[missingBinding];
  }

  return env;
}

function createPublishRequest({
  objectKey = OBJECT_KEY,
  caption = CAPTION,
  invalidJson = false,
} = {}) {
  return new Request("http://localhost/api/publish", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: invalidJson
      ? "{invalid-json"
      : JSON.stringify({ objectKey, caption }),
  });
}

async function executePublish(
  env,
  {
    request = createPublishRequest(),
    session = createSession(),
  } = {}
) {
  return handlePublishingRoutes({
    request,
    env,
    pathname: "/api/publish",
    method: "POST",
    session,
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createMetaMock({
  statuses = ["FINISHED"],
  publishSuccess = true,
  createSuccess = true,
} = {}) {
  const calls = [];
  let statusIndex = 0;

  const mockFetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method ?? "GET";

    calls.push({ url: url.toString(), method, body: options.body });

    if (
      method === "POST" &&
      url.pathname.endsWith(`/${INSTAGRAM_USER_ID}/media`)
    ) {
      if (!createSuccess) {
        return jsonResponse(
          { error: { message: "Mock container creation failure." } },
          400
        );
      }
      return jsonResponse({ id: CREATION_ID });
    }

    if (
      method === "GET" &&
      url.pathname.endsWith(`/${CREATION_ID}`)
    ) {
      const status = statuses[
        Math.min(statusIndex++, statuses.length - 1)
      ];
      return jsonResponse({
        status_code: status,
        status,
      });
    }

    if (
      method === "POST" &&
      url.pathname.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
    ) {
      if (!publishSuccess) {
        return jsonResponse(
          {
            error: {
              message: "Mock Meta publishing failure.",
              code: 100,
            },
          },
          500
        );
      }
      return jsonResponse({ id: MEDIA_ID });
    }

    throw new Error(`Unexpected Meta request: ${method} ${url}`);
  };

  return { calls, mockFetch };
}

async function withMockFetch(mockFetch, action) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    return await action();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("publishes successfully after container is FINISHED", async () => {
  const env = await createTestEnvironment();
  const meta = createMetaMock();

  const response = await withMockFetch(meta.mockFetch, () =>
    executePublish(env)
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.published, true);
  assert.equal(body.dryRun, false);
  assert.equal(body.mediaId, MEDIA_ID);
  assert.equal(meta.calls.length, 3);
  assert.equal(meta.calls[0].method, "POST");
  assert.equal(meta.calls[1].method, "GET");
  assert.equal(meta.calls[2].method, "POST");

  const containerBody = new URLSearchParams(meta.calls[0].body);
  assert.equal(
    containerBody.get("image_url"),
    `https://images.example.test/${OBJECT_KEY}`
  );
  assert.equal(containerBody.get("caption"), CAPTION);

  const publishBody = new URLSearchParams(meta.calls[2].body);
  assert.equal(publishBody.get("creation_id"), CREATION_ID);
});

test("waits while container is IN_PROGRESS and publishes after FINISHED", async () => {
  const env = await createTestEnvironment();
  const meta = createMetaMock({
    statuses: ["IN_PROGRESS", "FINISHED"],
  });

  const response = await withMockFetch(meta.mockFetch, () =>
    executePublish(env)
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(meta.calls.filter((call) => call.method === "GET").length, 2);
  assert.equal(meta.calls.filter((call) =>
    call.url.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
  ).length, 1);
});

test("does not publish in development even when the publish flag is accidentally enabled", async () => {
  const env = await createTestEnvironment({
    appEnv: "development",
    instagramPublishEnabled: "true",
  });
  const meta = createMetaMock();

  const response = await withMockFetch(meta.mockFetch, () =>
    executePublish(env)
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.published, false);
  assert.equal(body.dryRun, true);
  assert.equal(body.creationId, CREATION_ID);
  assert.equal(body.mediaId, `dry-run-${CREATION_ID}`);
  assert.equal(
    meta.calls.some((call) =>
      call.url.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
    ),
    false
  );
  assert.equal(meta.calls.length, 2);
});

test("does not publish in production when the publish flag is false", async () => {
  const env = await createTestEnvironment({
    appEnv: "production",
    instagramPublishEnabled: "false",
  });
  const meta = createMetaMock();

  const response = await withMockFetch(meta.mockFetch, () =>
    executePublish(env)
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.published, false);
  assert.equal(body.dryRun, true);
  assert.equal(
    meta.calls.some((call) =>
      call.url.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
    ),
    false
  );
  assert.equal(meta.calls.length, 2);
});

test("does not publish in production when the publish flag is missing", async () => {
  const env = await createTestEnvironment({
    appEnv: "production",
    instagramPublishEnabled: null,
  });
  const meta = createMetaMock();

  const response = await withMockFetch(meta.mockFetch, () =>
    executePublish(env)
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.published, false);
  assert.equal(body.dryRun, true);
  assert.equal(
    meta.calls.some((call) =>
      call.url.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
    ),
    false
  );
  assert.equal(meta.calls.length, 2);
});

test("rejects request without an authenticated session", async () => {
  const env = await createTestEnvironment();

  const response = await executePublish(env, {
    session: null,
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.success, false);
});

test("rejects when a required publishing binding is missing", async () => {
  const env = await createTestEnvironment({
    missingBinding: "META_TOKEN_ENCRYPTION_KEY",
  });

  const response = await executePublish(env);
  const body = await response.json();

  assert.equal(response.status, 500);
  assert.equal(body.success, false);
  assert.match(body.message, /bindings are missing/i);
});

test("rejects invalid JSON", async () => {
  const env = await createTestEnvironment();

  const response = await executePublish(env, {
    request: createPublishRequest({ invalidJson: true }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
});

test("rejects invalid objectKey", async () => {
  const env = await createTestEnvironment();

  const response = await executePublish(env, {
    request: createPublishRequest({
      objectKey: "../private.jpg",
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
});

test("rejects blank caption", async () => {
  const env = await createTestEnvironment();

  const response = await executePublish(env, {
    request: createPublishRequest({ caption: "   " }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
});

test("rejects caption longer than the configured maximum", async () => {
  const env = await createTestEnvironment();

  const response = await executePublish(env, {
    request: createPublishRequest({
      caption: "x".repeat(MAX_CAPTION_LENGTH + 1),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
});

test("returns 404 when the uploaded image does not exist", async () => {
  const env = await createTestEnvironment({ image: null });

  const response = await executePublish(env);
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.equal(body.success, false);
});

test("does not expose another user's uploaded image", async () => {
  const env = await createTestEnvironment({
    image: {
      size: 1024,
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: {
        ownerUserId: OTHER_USER_ID,
        instagramUserId: INSTAGRAM_USER_ID,
      },
    },
  });

  const response = await executePublish(env);
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.equal(body.success, false);
});

test("rejects uploaded image with unsupported content type", async () => {
  const env = await createTestEnvironment({
    image: {
      size: 1024,
      httpMetadata: { contentType: "image/png" },
      customMetadata: {
        ownerUserId: USER_ID,
        instagramUserId: INSTAGRAM_USER_ID,
      },
    },
  });

  const response = await executePublish(env);
  const body = await response.json();

  assert.equal(response.status, 415);
  assert.equal(body.success, false);
});

test("rejects uploaded image larger than the configured maximum", async () => {
  const env = await createTestEnvironment({
    image: {
      size: 8 * 1024 * 1024 + 1,
      httpMetadata: { contentType: "image/jpeg" },
      customMetadata: {
        ownerUserId: USER_ID,
        instagramUserId: INSTAGRAM_USER_ID,
      },
    },
  });

  const response = await executePublish(env);
  const body = await response.json();

  assert.equal(response.status, 415);
  assert.equal(body.success, false);
});

test("returns conflict when the Instagram account has no saved token", async () => {
  const env = await createTestEnvironment({ tokenExists: false });

  const response = await executePublish(env);
  const body = await response.json();

  assert.equal(response.status, 409);
  assert.equal(body.success, false);
});

test("returns 502 when Meta reports ERROR for the media container", async () => {
  const env = await createTestEnvironment();
  const meta = createMetaMock({ statuses: ["ERROR"] });

  const response = await withMockFetch(meta.mockFetch, () =>
    executePublish(env)
  );
  const body = await response.json();

  assert.equal(response.status, 502);
  assert.equal(body.success, false);
  assert.equal(meta.calls.length, 2);
  assert.equal(
    meta.calls.some((call) =>
      call.url.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
    ),
    false
  );
});

test("returns 502 when Meta reports EXPIRED for the media container", async () => {
  const env = await createTestEnvironment();
  const meta = createMetaMock({ statuses: ["EXPIRED"] });

  const response = await withMockFetch(meta.mockFetch, () =>
    executePublish(env)
  );
  const body = await response.json();

  assert.equal(response.status, 502);
  assert.equal(body.success, false);
  assert.equal(meta.calls.length, 2);
});

test("returns 502 when media_publish fails and does not retry automatically", async () => {
  const env = await createTestEnvironment();
  const meta = createMetaMock({ publishSuccess: false });

  const response = await withMockFetch(meta.mockFetch, () =>
    executePublish(env)
  );
  const body = await response.json();

  assert.equal(response.status, 502);
  assert.equal(body.success, false);
  assert.match(body.message, /uncertain/i);
  assert.equal(
    meta.calls.filter((call) =>
      call.url.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
    ).length,
    1
  );
});

test("returns 502 when media_publish response does not contain a media ID", async () => {
  const env = await createTestEnvironment();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method ?? "GET";

    if (method === "POST" && url.pathname.endsWith(`/${INSTAGRAM_USER_ID}/media`)) {
      return jsonResponse({ id: CREATION_ID });
    }
    if (method === "GET" && url.pathname.endsWith(`/${CREATION_ID}`)) {
      return jsonResponse({ status_code: "FINISHED" });
    }
    if (method === "POST" && url.pathname.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)) {
      return jsonResponse({});
    }
    throw new Error(`Unexpected Meta request: ${method} ${url}`);
  };

  try {
    const response = await executePublish(env);
    const body = await response.json();

    assert.equal(response.status, 502);
    assert.equal(body.success, false);
    assert.match(body.message, /uncertain/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
