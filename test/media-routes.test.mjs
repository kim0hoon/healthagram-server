import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { handleMediaRoutes } from "../src/instagram/media-routes.js";

const USER_ID = "local-test-user";
const INSTAGRAM_USER_ID = "123456789";
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00]);

function createSession() {
  return {
    sessionId: randomUUID(),
    userId: USER_ID,
    instagramUserId: INSTAGRAM_USER_ID,
    username: "local-test",
  };
}

function createEnv({ missingBinding = null } = {}) {
  const stored = new Map();
  const env = {
    R2_PUBLIC_BASE_URL: "https://images.example.test",
    HEALTHAGRAM_MEDIA: {
      async put(key, bytes, options) {
        stored.set(key, { bytes, options });
      },
    },
  };

  if (missingBinding) delete env[missingBinding];

  return { env, stored };
}

function createUploadRequest({
  bytes = JPEG_BYTES,
  contentType = "image/jpeg",
  contentLength = bytes.length,
} = {}) {
  return new Request("http://localhost/api/media", {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(contentLength),
    },
    body: bytes,
  });
}

async function executeUpload(env, {
  request = createUploadRequest(),
  session = createSession(),
} = {}) {
  return handleMediaRoutes({
    request,
    env,
    pathname: "/api/media",
    method: "POST",
    session,
  });
}

test("uploads a valid JPEG to R2 and returns its objectKey", async () => {
  const { env, stored } = createEnv();

  const response = await executeUpload(env);
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.success, true);
  assert.match(body.objectKey, /^uploads\/.+\.jpg$/);
  assert.equal(body.imageUrl, `https://images.example.test/${body.objectKey}`);
  assert.equal(body.size, JPEG_BYTES.length);
  assert.equal(stored.size, 1);

  const uploaded = stored.get(body.objectKey);
  assert.deepEqual([...uploaded.bytes], [...JPEG_BYTES]);
  assert.equal(uploaded.options.httpMetadata.contentType, "image/jpeg");
  assert.equal(uploaded.options.customMetadata.ownerUserId, USER_ID);
  assert.equal(
    uploaded.options.customMetadata.instagramUserId,
    INSTAGRAM_USER_ID
  );
});

test("rejects upload without an authenticated session", async () => {
  const { env } = createEnv();

  const response = await executeUpload(env, { session: null });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.equal(body.success, false);
});

test("rejects upload when the R2 binding is missing", async () => {
  const { env } = createEnv({ missingBinding: "HEALTHAGRAM_MEDIA" });

  const response = await executeUpload(env);
  const body = await response.json();

  assert.equal(response.status, 500);
  assert.equal(body.success, false);
});

test("rejects upload when the public R2 URL is missing", async () => {
  const { env } = createEnv({ missingBinding: "R2_PUBLIC_BASE_URL" });

  const response = await executeUpload(env);
  const body = await response.json();

  assert.equal(response.status, 500);
  assert.equal(body.success, false);
});

test("rejects non-JPEG content type", async () => {
  const { env } = createEnv();

  const response = await executeUpload(env, {
    request: createUploadRequest({ contentType: "image/png" }),
  });
  const body = await response.json();

  assert.equal(response.status, 415);
  assert.equal(body.success, false);
});

test("rejects invalid JPEG bytes", async () => {
  const { env } = createEnv();

  const response = await executeUpload(env, {
    request: createUploadRequest({
      bytes: new Uint8Array([0x00, 0x01, 0x02]),
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 415);
  assert.equal(body.success, false);
});

test("rejects an image larger than 8 MB based on Content-Length", async () => {
  const { env } = createEnv();

  const response = await executeUpload(env, {
    request: createUploadRequest({
      contentLength: 8 * 1024 * 1024 + 1,
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 413);
  assert.equal(body.success, false);
});
