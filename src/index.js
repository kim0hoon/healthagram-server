import { jsonResponse, isAuthorized, unauthorizedResponse } from "./lib/http.js";
import { handleAuthRoutes } from "./auth/routes.js";
import { handleDebugRoutes } from "./instagram/debug-routes.js";
import { handleMediaRoutes } from "./instagram/media-routes.js";
import { handlePublishingRoutes } from "./instagram/publishing-routes.js";
import { handleAiReviewRequest } from "./reviews/handler.js";

// Worker entry point. Route behavior and URL contracts are preserved.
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

      // Existing API-key protected routes.
      const protectedPaths = [
        "/debug/bindings",
        "/debug/instagram-account",
        "/debug/publishing-limit",
        "/debug/create-media",
        "/debug/media-status",
        "/debug/publish",
        "/api/media",
        "/api/publish",
        "/api/reviews",
      ];

      const isPublishJobPath = pathname.startsWith("/api/publish/");
      const isProtected =
        protectedPaths.includes(pathname) || isPublishJobPath;

      if (isProtected && !isAuthorized(request, env)) {
        return unauthorizedResponse();
      }

      const routeContext = {
        request,
        env,
        url,
        pathname,
        method,
      };

      // Diagnostic routes.
      const debugResponse = await handleDebugRoutes(routeContext);
      if (debugResponse) return debugResponse;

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
