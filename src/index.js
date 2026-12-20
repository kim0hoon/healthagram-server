
import { jsonResponse, unauthorizedResponse } from "./lib/http.js";
import { handleAuthRoutes } from "./auth/routes.js";
import { handleMediaRoutes } from "./instagram/media-routes.js";
import { handlePublishingRoutes } from "./instagram/publishing-routes.js";
import { handleAiReviewRequest } from "./reviews/handler.js";
import { authenticateSession } from "./db/sessions.js";

const DEV_WORKER_CALLBACK_URL =
  "https://healthagram-auth-dev.gns9460.workers.dev/auth/meta/callback";

// Worker entry point.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    const pathname = url.pathname;

    try {
      // Worker health check.
      if (pathname === "/" && method === "GET") {
        return new Response("Healthagram Auth Worker is running!");
      }

      // Forward Dev OAuth Callback requests to the Dev Worker.
      if (
        pathname === "/auth/meta/callback" &&
        method === "GET" &&
        env.APP_ENV === "production"
      ) {
        const state = url.searchParams.get("state");

        if (state?.startsWith("dev:")) {
          const devCallbackUrl = new URL(
            DEV_WORKER_CALLBACK_URL
          );

          devCallbackUrl.search = url.search;

          return Response.redirect(
            devCallbackUrl.toString(),
            302
          );
        }
      }

      // Session-protected application routes.
      const isSessionProtected =
        pathname === "/api/media" ||
        pathname === "/api/publish" ||
        pathname.startsWith("/api/publish/") ||
        pathname === "/api/reviews";

      let session = null;

      if (isSessionProtected) {
        session = await authenticateSession(request, env);

        if (!session) {
          return unauthorizedResponse();
        }
      }

      const routeContext = {
        request,
        env,
        url,
        pathname,
        method,
        session,
      };

      // OAuth and Healthagram session routes.
      const authResponse = await handleAuthRoutes(routeContext);
      if (authResponse) return authResponse;

      // AI review.
      if (pathname === "/api/reviews" && method === "POST") {
        return await handleAiReviewRequest(request, env);
      }

      // Image upload.
      const mediaResponse = await handleMediaRoutes(routeContext);
      if (mediaResponse) return mediaResponse;

      // Instagram publishing.
      const publishingResponse =
        await handlePublishingRoutes(routeContext);
      if (publishingResponse) return publishingResponse;

      return new Response("Not Found", { status: 404 });
    } catch (error) {
      console.error("WORKER_ERROR", error);

      return jsonResponse(
        {
          success: false,
          message: "Internal Worker error.",
          error:
            error instanceof Error
              ? error.message
              : String(error),
        },
        500
      );
    }
  },
};
