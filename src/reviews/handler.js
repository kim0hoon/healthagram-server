import { MAX_REVIEW_REQUEST_SIZE } from "../config.js";
import { jsonResponse } from "../lib/http.js";
import { generateAiReview } from "./openai.js";
import {
  isValidReviewRecord,
  isValidPreviousRecords,
} from "./validation.js";

// HTTP handler for POST /api/reviews.
export async function handleAiReviewRequest(request, env) {
  const contentLength = Number(request.headers.get("Content-Length"));

  if (
    Number.isFinite(contentLength) &&
    contentLength > MAX_REVIEW_REQUEST_SIZE
  ) {
    return jsonResponse(
      {
        success: false,
        message: "Request body is too large.",
      },
      413
    );
  }

  let rawBody;

  try {
    rawBody = await request.text();
  } catch {
    return jsonResponse(
      {
        success: false,
        message: "Unable to read request body.",
      },
      400
    );
  }

  if (new TextEncoder().encode(rawBody).length > MAX_REVIEW_REQUEST_SIZE) {
    return jsonResponse(
      {
        success: false,
        message: "Request body is too large.",
      },
      413
    );
  }

  let body;

  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonResponse(
      {
        success: false,
        message: "Invalid JSON body.",
      },
      400
    );
  }

  if (
    !body ||
    typeof body !== "object" ||
    body.schemaVersion !== 1 ||
    !isValidReviewRecord(body.record) ||
    (body.previousRecords !== undefined &&
      !isValidPreviousRecords(body.previousRecords))
  ) {
    return jsonResponse(
      {
        success: false,
        message: "Invalid review request.",
      },
      400
    );
  }

  try {
    const previousRecords = body.previousRecords ?? [];
    const review = await generateAiReview(
      body.record,
      previousRecords,
      env
    );

    return jsonResponse({ review });
  } catch (error) {
    console.error("AI_REVIEW_ERROR", error);

    return jsonResponse(
      {
        success: false,
        message: "AI review generation failed.",
      },
      502
    );
  }
}
