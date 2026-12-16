import {
  IG_USER_ID,
  MAX_CAPTION_LENGTH,
  MAX_IMAGE_SIZE,
  UPLOAD_PREFIX,
} from "../config.js";
import { jsonResponse } from "../lib/http.js";
import { getPublicImageUrl } from "../lib/media.js";
import { hasPublishingBindings } from "../lib/bindings.js";
import {
  getPublishJob,
  savePublishJob,
} from "../storage/publish-jobs.js";
import { graphApiRequest } from "../meta/client.js";

// Instagram publishing and publish-job status/commit routes.
export async function handlePublishingRoutes({
  request,
  env,
  url,
  pathname,
  method,
}) {
  // 실제 앱용 Instagram 미디어 컨테이너 생성
  if (pathname === "/api/publish" && method === "POST") {
    if (!hasPublishingBindings(env)) {
      return jsonResponse(
        {
          success: false,
          message: "Publishing bindings are missing.",
        },
        500
      );
    }

    let body = {};

    try {
      body = await request.json();
    } catch {
      return jsonResponse(
        {
          success: false,
          message: "Invalid JSON body.",
        },
        400
      );
    }

    const objectKey = body.objectKey;
    const caption =
      typeof body.caption === "string"
        ? body.caption.slice(0, MAX_CAPTION_LENGTH)
        : "";

    if (
      typeof objectKey !== "string" ||
      !objectKey.startsWith(UPLOAD_PREFIX) ||
      objectKey.includes("..") ||
      !objectKey.endsWith(".jpg")
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid objectKey.",
        },
        400
      );
    }

    const object = await env.HEALTHAGRAM_MEDIA.head(
      objectKey
    );

    if (!object) {
      return jsonResponse(
        {
          success: false,
          message: "Uploaded image not found.",
        },
        404
      );
    }

    if (
      object.httpMetadata?.contentType !== "image/jpeg" ||
      object.size > MAX_IMAGE_SIZE
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Uploaded image is invalid.",
        },
        415
      );
    }

    const imageUrl = getPublicImageUrl(
      env,
      objectKey
    );

    const formData = new URLSearchParams();
    formData.set("image_url", imageUrl);
    formData.set("caption", caption);

    const result = await graphApiRequest(
      `${IG_USER_ID}/media`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: formData.toString(),
      },
      env.META_ACCESS_TOKEN
    );

    const jobId = crypto.randomUUID();

    const job = {
      jobId,
      objectKey,
      creationId: result.id,
      status: "PROCESSING",
      createdAt: new Date().toISOString(),
      mediaId: null,
    };

    await savePublishJob(env, jobId, job);

    return jsonResponse(
      {
        success: true,
        message: "Instagram media container created.",
        jobId,
        creationId: result.id,
        status: job.status,
      },
      201
    );
  }

  // 실제 앱용 게시 작업 상태 확인
  const publishStatusMatch = pathname.match(
    /^\/api\/publish\/([0-9a-f-]{36})$/
  );

  if (
    publishStatusMatch &&
    method === "GET"
  ) {
    const jobId = publishStatusMatch[1];
    const job = await getPublishJob(env, jobId);

    if (!job) {
      return jsonResponse(
        {
          success: false,
          message: "Publish job not found or expired.",
        },
        404
      );
    }

    if (
      job.status === "PUBLISHED" ||
      job.status === "FAILED"
    ) {
      return jsonResponse({
        success: true,
        jobId,
        status: job.status,
        mediaId: job.mediaId,
      });
    }

    const result = await graphApiRequest(
      `${job.creationId}?fields=status_code,status`,
      {},
      env.META_ACCESS_TOKEN
    );

    job.status = result.status_code ?? "UNKNOWN";
    job.metaStatus = result.status ?? null;
    job.updatedAt = new Date().toISOString();

    await savePublishJob(env, jobId, job);

    return jsonResponse({
      success: true,
      jobId,
      creationId: job.creationId,
      status: job.status,
      metaStatus: job.metaStatus,
    });
  }

  // 실제 앱용 Instagram 게시 확정
  const publishCommitMatch = pathname.match(
    /^\/api\/publish\/([0-9a-f-]{36})\/commit$/
  );

  if (
    publishCommitMatch &&
    method === "POST"
  ) {
    const jobId = publishCommitMatch[1];
    const job = await getPublishJob(env, jobId);

    if (!job) {
      return jsonResponse(
        {
          success: false,
          message: "Publish job not found or expired.",
        },
        404
      );
    }

    if (job.status === "PUBLISHED") {
      return jsonResponse({
        success: true,
        message: "This job has already been published.",
        jobId,
        mediaId: job.mediaId,
      });
    }

    if (job.status === "PUBLISHING") {
      return jsonResponse(
        {
          success: false,
          message: "Publishing is already in progress.",
        },
        409
      );
    }

    const statusResult = await graphApiRequest(
      `${job.creationId}?fields=status_code,status`,
      {},
      env.META_ACCESS_TOKEN
    );

    if (statusResult.status_code !== "FINISHED") {
      return jsonResponse(
        {
          success: false,
          message: "Media container is not ready to publish.",
          status: statusResult.status_code,
          metaStatus: statusResult.status,
        },
        409
      );
    }

    // 게시 요청 전에 상태 저장
    job.status = "PUBLISHING";
    job.updatedAt = new Date().toISOString();

    await savePublishJob(env, jobId, job);

    try {
      const formData = new URLSearchParams();
      formData.set("creation_id", job.creationId);

      const result = await graphApiRequest(
        `${IG_USER_ID}/media_publish`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: formData.toString(),
        },
        env.META_ACCESS_TOKEN
      );

      job.status = "PUBLISHED";
      job.mediaId = result.id;
      job.publishedAt = new Date().toISOString();

      await savePublishJob(env, jobId, job);

      return jsonResponse({
        success: true,
        message: "Instagram post published.",
        jobId,
        mediaId: result.id,
      });
    } catch (error) {
      // 네트워크 오류 시 게시 여부가 불명확할 수 있으므로
      // 자동 재시도하지 않고 PUBLISHING 상태를 유지한다.
      console.error("PUBLISH_COMMIT_ERROR", error);

      return jsonResponse(
        {
          success: false,
          message: "Publishing result is uncertain. Do not retry automatically.",
          jobId,
        },
        502
      );
    }
  }

  return null;
}
