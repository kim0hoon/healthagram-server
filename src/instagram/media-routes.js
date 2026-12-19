import {
  MAX_IMAGE_SIZE,
  UPLOAD_PREFIX,
} from "../config.js";
import { jsonResponse } from "../lib/http.js";
import { getPublicImageUrl } from "../lib/media.js";
import { isJpeg } from "../lib/validation.js";

// Image upload route backed by the HEALTHAGRAM_MEDIA R2 binding.
// Every uploaded object is tagged with its Healthagram owner.
export async function handleMediaRoutes({
  request,
  env,
  pathname,
  method,
  session,
}) {
  if (pathname === "/api/media" && method === "POST") {
    if (!session?.userId || !session?.instagramUserId) {
      return jsonResponse(
        {
          success: false,
          message: "Unauthorized.",
        },
        401
      );
    }

    if (!env.HEALTHAGRAM_MEDIA) {
      return jsonResponse(
        {
          success: false,
          message: "HEALTHAGRAM_MEDIA R2 binding is missing.",
        },
        500
      );
    }

    if (!env.R2_PUBLIC_BASE_URL) {
      return jsonResponse(
        {
          success: false,
          message: "R2_PUBLIC_BASE_URL is missing.",
        },
        500
      );
    }

    const contentType = request.headers
      .get("Content-Type")
      ?.split(";")[0]
      .trim()
      .toLowerCase();

    if (contentType !== "image/jpeg") {
      return jsonResponse(
        {
          success: false,
          message: "Only image/jpeg is supported.",
        },
        415
      );
    }

    const contentLength = Number(
      request.headers.get("Content-Length")
    );

    if (
      !Number.isFinite(contentLength) ||
      contentLength <= 0 ||
      contentLength > MAX_IMAGE_SIZE
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Image size must be between 1 byte and 8 MB.",
        },
        413
      );
    }

    const bytes = new Uint8Array(
      await request.arrayBuffer()
    );

    if (
      bytes.length !== contentLength ||
      bytes.length > MAX_IMAGE_SIZE
    ) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid image size.",
        },
        400
      );
    }

    if (!isJpeg(bytes)) {
      return jsonResponse(
        {
          success: false,
          message: "Invalid JPEG image.",
        },
        415
      );
    }

    const mediaId = crypto.randomUUID();
    const key = `${UPLOAD_PREFIX}${mediaId}.jpg`;
    const uploadedAt = new Date().toISOString();

    await env.HEALTHAGRAM_MEDIA.put(key, bytes, {
      httpMetadata: {
        contentType: "image/jpeg",
        cacheControl: "public, max-age=31536000, immutable",
      },
      customMetadata: {
        mediaId,
        uploadedAt,
        ownerUserId: session.userId,
        instagramUserId: session.instagramUserId,
      },
    });

    const imageUrl = getPublicImageUrl(env, key);

    return jsonResponse(
      {
        success: true,
        message: "Image uploaded successfully.",
        mediaId,
        objectKey: key,
        imageUrl,
        size: bytes.length,
      },
      201
    );
  }

  return null;
}
