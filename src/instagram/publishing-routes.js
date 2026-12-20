
import {
  MAX_CAPTION_LENGTH,
  MAX_IMAGE_SIZE,
  UPLOAD_PREFIX,
} from "../config.js";

import { getInstagramAccessToken } from "../db/instagram-accounts.js";
import { jsonResponse } from "../lib/http.js";
import { getPublicImageUrl } from "../lib/media.js";
import { hasPublishingBindings } from "../lib/bindings.js";
import { graphApiRequest } from "../meta/client.js";

const POLLING_INTERVAL_MS = 1_000;
const POLLING_TIMEOUT_MS = 60_000;

/**
 * Actual Instagram publishing is allowed only in an explicitly enabled
 * production environment. Missing or unexpected values fail closed.
 */
function isInstagramPublishingEnabled(env) {
  return (
    env.APP_ENV === "production" &&
    env.INSTAGRAM_PUBLISH_ENABLED === "true"
  );
}

function unauthorizedResponse() {
  return jsonResponse(
    {
      success: false,
      message: "Unauthorized.",
    },
    401
  );
}

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function getSessionInstagramToken(env, session) {
  if (!session?.instagramUserId) {
    return null;
  }

  return getInstagramAccessToken(
    env,
    session.instagramUserId
  );
}

function mapMetaStatus(statusCode) {
  switch (statusCode?.trim()?.toUpperCase()) {
    case "IN_PROGRESS":
      return "PROCESSING";

    case "FINISHED":
      return "FINISHED";

    case "ERROR":
    case "EXPIRED":
      return "FAILED";

    default:
      return "UNKNOWN";
  }
}

/**
 * Meta media container가 게시 가능한 상태가 될 때까지 대기한다.
 *
 * FINISHED: 게시 가능
 * ERROR / EXPIRED: 처리 실패
 * UNKNOWN: 알 수 없는 상태
 * Timeout: 제한 시간 초과
 */
async function awaitMediaContainerReady(
  creationId,
  accessToken
) {
  const deadline = Date.now() + POLLING_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const result = await graphApiRequest(
      `${creationId}?fields=status_code,status`,
      {},
      accessToken
    );

    const status = mapMetaStatus(result.status_code);

    if (status === "FINISHED") {
      return;
    }

    if (status === "FAILED") {
      throw new Error(
        `Instagram media container failed: ${result.status_code}`
      );
    }

    if (status === "UNKNOWN") {
      throw new Error(
        `Unknown Instagram media container status: ${result.status_code}`
      );
    }

    await delay(POLLING_INTERVAL_MS);
  }

  throw new Error(
    "Instagram media container processing timed out."
  );
}

/**
 * Instagram media container를 실제 게시한다.
 *
 * 이 요청이 실패하면 게시 결과가 불확실할 수 있으므로
 * 자동으로 다시 호출하지 않는다.
 */
async function publishInstagramMedia(
  instagramUserId,
  creationId,
  accessToken
) {
  const formData = new URLSearchParams();

  formData.set("creation_id", creationId);

  return graphApiRequest(
    `${instagramUserId}/media_publish`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: formData.toString(),
    },
    accessToken
  );
}

export async function handlePublishingRoutes({
  request,
  env,
  pathname,
  method,
  session,
}) {
  if (pathname !== "/api/publish" || method !== "POST") {
    return null;
  }

  // 1. 인증 및 세션 확인
  if (!session?.userId || !session?.instagramUserId) {
    return unauthorizedResponse();
  }

  if (!hasPublishingBindings(env)) {
    return jsonResponse(
      {
        success: false,
        message: "Publishing bindings are missing.",
      },
      500
    );
  }

  // 2. 요청 데이터 파싱
  let body;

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

  const objectKey = body?.objectKey;

  const caption =
    typeof body?.caption === "string"
      ? body.caption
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

  if (
    !caption.trim() ||
    caption.length > MAX_CAPTION_LENGTH
  ) {
    return jsonResponse(
      {
        success: false,
        message: "Invalid caption.",
      },
      400
    );
  }

  // 3. R2 이미지 확인
  const object = await env.HEALTHAGRAM_MEDIA.head(objectKey);

  if (!object) {
    return jsonResponse(
      {
        success: false,
        message: "Uploaded image not found.",
      },
      404
    );
  }

  // 업로드한 사용자와 Instagram 계정 소유권 확인
  if (
    object.customMetadata?.ownerUserId !== session.userId ||
    object.customMetadata?.instagramUserId !==
    session.instagramUserId
  ) {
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

  // 4. 세션에 연결된 Instagram Access Token 조회
  const accessToken = await getSessionInstagramToken(
    env,
    session
  );

  if (!accessToken) {
    return jsonResponse(
      {
        success: false,
        message: "Instagram account is not connected.",
      },
      409
    );
  }

  // 5. R2 이미지 URL 생성
  const imageUrl = getPublicImageUrl(env, objectKey);

  // 6. Meta media container 생성
  const formData = new URLSearchParams();

  formData.set("image_url", imageUrl);
  formData.set("caption", caption);

  const containerResult = await graphApiRequest(
    `${session.instagramUserId}/media`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: formData.toString(),
    },
    accessToken
  );

  const creationId = containerResult.id;

  if (
    typeof creationId !== "string" ||
    !creationId
  ) {
    return jsonResponse(
      {
        success: false,
        message: "Invalid Instagram media container response.",
      },
      502
    );
  }

  // 7. 컨테이너 처리 완료 대기
  try {
    await awaitMediaContainerReady(
      creationId,
      accessToken
    );
  } catch (error) {
    console.error("MEDIA_CONTAINER_ERROR", error);

    return jsonResponse(
      {
        success: false,
        message: "Instagram media container is not ready.",
        error: error.message ?? String(error),
      },
      502
    );
  }

  // 8. Dev and local environments may create and process a Meta media
  // container, but must never publish it to the Instagram feed.
  if (!isInstagramPublishingEnabled(env)) {
    return jsonResponse({
      success: true,
      published: false,
      dryRun: true,
      message:
        "Media container is ready. Instagram publishing is disabled in this environment.",
      creationId,
      mediaId: `dry-run-${creationId}`,
    });
  }

  // 9. 실제 Instagram 게시
  try {
    const publishResult = await publishInstagramMedia(
      session.instagramUserId,
      creationId,
      accessToken
    );

    if (
      typeof publishResult.id !== "string" ||
      !publishResult.id
    ) {
      throw new Error(
        "Instagram publish response does not contain media ID."
      );
    }

    return jsonResponse({
      success: true,
      published: true,
      dryRun: false,
      message: "Instagram post published.",
      mediaId: publishResult.id,
    });
  } catch (error) {
    // 실제 게시 성공 여부를 확정할 수 없는 경우
    // 자동 재시도하지 않는다.
    console.error("PUBLISH_RESULT_UNCERTAIN", error);

    return jsonResponse(
      {
        success: false,
        message:
          "Publishing result is uncertain. Do not retry automatically.",
      },
      502
    );
  }
}
