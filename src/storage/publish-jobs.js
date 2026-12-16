import { JOB_PREFIX, JOB_TTL_SECONDS } from "../config.js";

// Publish jobs are temporarily stored in the OAUTH_STATE KV namespace.
export async function savePublishJob(env, jobId, job) {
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

export async function getPublishJob(env, jobId) {
  if (!env.OAUTH_STATE) {
    throw new Error("OAUTH_STATE binding is missing.");
  }

  const value = await env.OAUTH_STATE.get(
    `${JOB_PREFIX}${jobId}`
  );

  if (!value) return null;

  return JSON.parse(value);
}
