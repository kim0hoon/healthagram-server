
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, webcrypto } from "node:crypto";

import { handlePublishingRoutes } from "../src/instagram/publishing-routes.js";
import { encryptAccessToken } from "../src/lib/token-crypto.js";
import { JOB_PREFIX } from "../src/config.js";

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const USER_ID = "local-test-user";
const OTHER_USER_ID = "other-test-user";
const INSTAGRAM_USER_ID = "123456789";
const CREATION_ID = "test-creation-id";
const MEDIA_ID = "test-published-media-id";
const ACCESS_TOKEN = "local-mock-access-token";

function createMockKV() {
  const storage = new Map();

  return {
    storage,

    async get(key) {
      return storage.get(key) ?? null;
    },

    async put(key, value) {
      storage.set(key, value);
    },
  };
}

async function createTestEnvironment() {
  const encryptionKey = randomBytes(32).toString("base64");

  const env = {
    META_TOKEN_ENCRYPTION_KEY: encryptionKey,
    OAUTH_STATE: createMockKV(),
  };

  const encrypted = await encryptAccessToken(
    ACCESS_TOKEN,
    env
  );

  env.DB = {
    prepare() {
      return {
        bind() {
          return {
            async first() {
              return {
                access_token_encrypted: encrypted.encrypted,
                access_token_iv: encrypted.iv,
              };
            },
          };
        },
      };
    },
  };

  return env;
}

function createSession(overrides = {}) {
  return {
    sessionId: randomUUID(),
    userId: USER_ID,
    instagramUserId: INSTAGRAM_USER_ID,
    username: "local-test",
    ...overrides,
  };
}

async function createPublishJob(
  env,
  status = "FINISHED",
  overrides = {}
) {
  const jobId = randomUUID();

  const job = {
    jobId,
    userId: USER_ID,
    instagramUserId: INSTAGRAM_USER_ID,
    objectKey: "uploads/local-test.jpg",
    creationId: CREATION_ID,
    status,
    metaStatus: null,
    createdAt: new Date().toISOString(),
    mediaId: null,
    ...overrides,
  };

  await env.OAUTH_STATE.put(
    `${JOB_PREFIX}${jobId}`,
    JSON.stringify(job)
  );

  return job;
}

async function executeCommit(
  env,
  jobId,
  session = createSession()
) {
  const request = new Request(
    `http://localhost/api/publish/${jobId}/commit`,
    {
      method: "POST",
    }
  );

  return handlePublishingRoutes({
    request,
    env,
    pathname: `/api/publish/${jobId}/commit`,
    method: "POST",
    session,
  });
}

async function executeGet(
  env,
  jobId,
  session = createSession()
) {
  const request = new Request(
    `http://localhost/api/publish/${jobId}`,
    {
      method: "GET",
    }
  );

  return handlePublishingRoutes({
    request,
    env,
    pathname: `/api/publish/${jobId}`,
    method: "GET",
    session,
  });
}

function createMetaMock({
  metaStatus = "FINISHED",
  publishSuccess = true,
} = {}) {
  const calls = [];

  const mockFetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method ?? "GET";

    calls.push({
      url: url.toString(),
      method,
    });

    // Meta media container status response.
    if (
      method === "GET" &&
      url.pathname.endsWith(`/${CREATION_ID}`)
    ) {
      return new Response(
        JSON.stringify({
          status_code: metaStatus,
          status: metaStatus,
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
          },
        }
      );
    }

    // Meta media_publish response.
    if (
      method === "POST" &&
      url.pathname.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
    ) {
      if (!publishSuccess) {
        return new Response(
          JSON.stringify({
            error: {
              message: "Mock Meta publishing failure.",
              code: 100,
            },
          }),
          {
            status: 500,
            headers: {
              "Content-Type": "application/json",
            },
          }
        );
      }

      return new Response(
        JSON.stringify({
          id: MEDIA_ID,
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
          },
        }
      );
    }

    throw new Error(
      `Unexpected Meta API request: ${method} ${url}`
    );
  };

  return {
    calls,
    mockFetch,
  };
}

// --------------------------------------------------
// Commit tests
// --------------------------------------------------

test("FINISHED -> PUBLISHING -> PUBLISHED", async () => {
  const env = await createTestEnvironment();
  const job = await createPublishJob(env);

  const originalFetch = globalThis.fetch;
  const meta = createMetaMock();

  globalThis.fetch = meta.mockFetch;

  try {
    const response = await executeCommit(env, job.jobId);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.status, undefined);
    assert.equal(body.mediaId, MEDIA_ID);

    const savedValue = await env.OAUTH_STATE.get(
      `${JOB_PREFIX}${job.jobId}`
    );

    const savedJob = JSON.parse(savedValue);

    assert.equal(savedJob.status, "PUBLISHED");
    assert.equal(savedJob.mediaId, MEDIA_ID);
    assert.ok(savedJob.publishedAt);

    // One status request + one publish request.
    assert.equal(meta.calls.length, 2);
    assert.equal(meta.calls[0].method, "GET");
    assert.equal(meta.calls[1].method, "POST");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("PROCESSING container cannot be committed", async () => {
  const env = await createTestEnvironment();
  const job = await createPublishJob(env);

  const originalFetch = globalThis.fetch;
  const meta = createMetaMock({
    metaStatus: "IN_PROGRESS",
  });

  globalThis.fetch = meta.mockFetch;

  try {
    const response = await executeCommit(env, job.jobId);
    const body = await response.json();

    assert.equal(response.status, 409);
    assert.equal(body.success, false);
    assert.equal(body.status, "PROCESSING");

    const savedJob = JSON.parse(
      await env.OAUTH_STATE.get(`${JOB_PREFIX}${job.jobId}`)
    );

    assert.equal(savedJob.status, "PROCESSING");

    // Status check only. No media_publish request.
    assert.equal(meta.calls.length, 1);
    assert.equal(meta.calls[0].method, "GET");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ERROR container becomes FAILED", async () => {
  const env = await createTestEnvironment();
  const job = await createPublishJob(env);

  const originalFetch = globalThis.fetch;
  const meta = createMetaMock({
    metaStatus: "ERROR",
  });

  globalThis.fetch = meta.mockFetch;

  try {
    const response = await executeCommit(env, job.jobId);
    const body = await response.json();

    assert.equal(response.status, 409);
    assert.equal(body.status, "FAILED");

    const savedJob = JSON.parse(
      await env.OAUTH_STATE.get(`${JOB_PREFIX}${job.jobId}`)
    );

    assert.equal(savedJob.status, "FAILED");
    assert.equal(savedJob.metaStatus, "ERROR");

    assert.equal(meta.calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Uncertain publish result keeps PUBLISHING", async () => {
  const env = await createTestEnvironment();
  const job = await createPublishJob(env);

  const originalFetch = globalThis.fetch;
  const meta = createMetaMock({
    metaStatus: "FINISHED",
    publishSuccess: false,
  });

  globalThis.fetch = meta.mockFetch;

  try {
    const response = await executeCommit(env, job.jobId);
    const body = await response.json();

    assert.equal(response.status, 502);
    assert.equal(body.success, false);
    assert.equal(body.status, "PUBLISHING");

    const savedJob = JSON.parse(
      await env.OAUTH_STATE.get(`${JOB_PREFIX}${job.jobId}`)
    );

    assert.equal(savedJob.status, "PUBLISHING");

    assert.equal(meta.calls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --------------------------------------------------
// GET status tests
// --------------------------------------------------

test("GET PUBLISHING job does not call Meta API", async () => {
  const env = await createTestEnvironment();

  const job = await createPublishJob(
    env,
    "PUBLISHING"
  );

  const originalFetch = globalThis.fetch;
  const meta = createMetaMock();

  globalThis.fetch = meta.mockFetch;

  try {
    const response = await executeGet(env, job.jobId);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.jobId, job.jobId);
    assert.equal(body.status, "PUBLISHING");

    // PUBLISHING is returned without another Meta API request.
    assert.equal(meta.calls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GET PUBLISHED job returns existing mediaId without calling Meta API", async () => {
  const env = await createTestEnvironment();

  const job = await createPublishJob(
    env,
    "PUBLISHED",
    {
      mediaId: MEDIA_ID,
    }
  );

  const originalFetch = globalThis.fetch;
  const meta = createMetaMock();

  globalThis.fetch = meta.mockFetch;

  try {
    const response = await executeGet(env, job.jobId);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.jobId, job.jobId);
    assert.equal(body.status, "PUBLISHED");
    assert.equal(body.mediaId, MEDIA_ID);

    // PUBLISHED is terminal. No Meta API request is needed.
    assert.equal(meta.calls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --------------------------------------------------
// Job ownership and existence tests
// --------------------------------------------------

test("GET another user's job returns 404", async () => {
  const env = await createTestEnvironment();
  const job = await createPublishJob(env);

  const otherSession = createSession({
    userId: OTHER_USER_ID,
    instagramUserId: "987654321",
  });

  const response = await executeGet(
    env,
    job.jobId,
    otherSession
  );

  const body = await response.json();

  assert.equal(response.status, 404);
  assert.equal(body.success, false);
});

test("Commit nonexistent job returns 404", async () => {
  const env = await createTestEnvironment();
  const missingJobId = randomUUID();

  const response = await executeCommit(
    env,
    missingJobId
  );

  const body = await response.json();

  assert.equal(response.status, 404);
  assert.equal(body.success, false);
});

test("Concurrent commits can both pass FINISHED preflight", async () => {
  const env = await createTestEnvironment();
  const job = await createPublishJob(env);

  const originalFetch = globalThis.fetch;

  let statusRequestCount = 0;
  let publishRequestCount = 0;

  let releaseStatusRequests;

  const statusBarrier = new Promise((resolve) => {
    releaseStatusRequests = resolve;
  });

  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method ?? "GET";

    // Both requests must finish their Meta status check
    // before either request can continue to media_publish.
    if (
      method === "GET" &&
      url.pathname.endsWith(`/${CREATION_ID}`)
    ) {
      statusRequestCount += 1;

      if (statusRequestCount === 2) {
        releaseStatusRequests();
      }

      await statusBarrier;

      return new Response(
        JSON.stringify({
          status_code: "FINISHED",
          status: "FINISHED",
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
          },
        }
      );
    }

    if (
      method === "POST" &&
      url.pathname.endsWith(`/${INSTAGRAM_USER_ID}/media_publish`)
    ) {
      publishRequestCount += 1;

      return new Response(
        JSON.stringify({
          id: `${MEDIA_ID}-${publishRequestCount}`,
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
          },
        }
      );
    }

    throw new Error(
      `Unexpected Meta API request: ${method} ${url}`
    );
  };

  try {
    const [responseA, responseB] = await Promise.all([
      executeCommit(env, job.jobId),
      executeCommit(env, job.jobId),
    ]);

    const [bodyA, bodyB] = await Promise.all([
      responseA.json(),
      responseB.json(),
    ]);

    assert.equal(statusRequestCount, 2);

    // Both requests passed the FINISHED preflight.
    assert.equal(responseA.status, 200);
    assert.equal(responseB.status, 200);

    assert.equal(bodyA.success, true);
    assert.equal(bodyB.success, true);

    // This demonstrates the current KV race condition.
    assert.equal(publishRequestCount, 2);

    const savedJob = JSON.parse(
      await env.OAUTH_STATE.get(`${JOB_PREFIX}${job.jobId}`)
    );

    assert.equal(savedJob.status, "PUBLISHED");
    assert.ok(savedJob.mediaId);
    assert.ok(savedJob.publishedAt);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
