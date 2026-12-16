import {
  IG_USER_ID,
  MAX_CAPTION_LENGTH,
  TEST_IMAGE_URL,
} from "../config.js";
import { jsonResponse } from "../lib/http.js";
import { isValidId } from "../lib/validation.js";
import { graphApiRequest } from "../meta/client.js";

// Existing diagnostic and Instagram test routes.
export async function handleDebugRoutes({
  request,
  env,
  url,
  pathname,
  method,
}) {
  // 바인딩 확인
  if (pathname === "/debug/bindings" && method === "GET") {
    return jsonResponse({
      success: true,
      hasOAuthState: !!env.OAUTH_STATE,
      hasMetaToken: !!env.META_ACCESS_TOKEN,
      hasApiKey: !!env.HEALTHAGRAM_API_KEY,
      hasR2Bucket: !!env.HEALTHAGRAM_MEDIA,
      hasR2PublicBaseUrl: !!env.R2_PUBLIC_BASE_URL,
    });
  }

  // Instagram 계정 조회
  if (
    pathname === "/debug/instagram-account" &&
    method === "GET"
  ) {
    if (!env.META_ACCESS_TOKEN) {
      return jsonResponse(
        {
          success: false,
          message: "META_ACCESS_TOKEN secret is missing.",
        },
        500
      );
    }

    const result = await graphApiRequest(
      "me/assigned_instagram_accounts?fields=id,username",
      {},
      env.META_ACCESS_TOKEN
    );

    return jsonResponse({
      success: true,
      accounts: result.data ?? [],
    });
  }

  // Instagram 게시 한도 확인
  if (
    pathname === "/debug/publishing-limit" &&
    method === "GET"
  ) {
    const result = await graphApiRequest(
      `${IG_USER_ID}/content_publishing_limit`,
      {},
      env.META_ACCESS_TOKEN
    );

    return jsonResponse({
      success: true,
      publishingLimit: result.data ?? [],
    });
  }

  // 테스트용 미디어 컨테이너 생성
  if (
    pathname === "/debug/create-media" &&
    method === "POST"
  ) {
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

    const caption =
      typeof body.caption === "string"
        ? body.caption.slice(0, MAX_CAPTION_LENGTH)
        : "Healthagram Instagram publishing test";

    const formData = new URLSearchParams();

    formData.set("image_url", TEST_IMAGE_URL);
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

    return jsonResponse({
      success: true,
      message: "Media container created.",
      creationId: result.id,
    });
  }

  // 테스트용 미디어 처리 상태 확인
  if (
    pathname === "/debug/media-status" &&
    method === "GET"
  ) {
    const creationId = url.searchParams.get("creation_id");

    if (!isValidId(creationId)) {
      return jsonResponse(
        {
          success: false,
          message: "Valid creation_id is required.",
        },
        400
      );
    }

    const result = await graphApiRequest(
      `${creationId}?fields=status_code,status`,
      {},
      env.META_ACCESS_TOKEN
    );

    return jsonResponse({
      success: true,
      creationId,
      statusCode: result.status_code,
      status: result.status,
    });
  }

  // 테스트용 Instagram 피드 게시
  if (
    pathname === "/debug/publish" &&
    method === "POST"
  ) {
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

    const creationId = body.creation_id;

    if (!isValidId(creationId)) {
      return jsonResponse(
        {
          success: false,
          message: "Valid creation_id is required.",
        },
        400
      );
    }

    const statusResult = await graphApiRequest(
      `${creationId}?fields=status_code,status`,
      {},
      env.META_ACCESS_TOKEN
    );

    if (statusResult.status_code !== "FINISHED") {
      return jsonResponse(
        {
          success: false,
          message: "Media container is not ready to publish.",
          statusCode: statusResult.status_code,
          status: statusResult.status,
        },
        409
      );
    }

    const formData = new URLSearchParams();
    formData.set("creation_id", creationId);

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

    return jsonResponse({
      success: true,
      message: "Instagram post published.",
      mediaId: result.id,
    });
  }

  return null;
}
