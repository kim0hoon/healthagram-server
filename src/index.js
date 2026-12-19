import { jsonResponse, isAuthorized, unauthorizedResponse } from "./lib/http.js";
import { handleAuthRoutes } from "./auth/routes.js";
import { handleDebugRoutes } from "./instagram/debug-routes.js";
import { handleMediaRoutes } from "./instagram/media-routes.js";
import { handlePublishingRoutes } from "./instagram/publishing-routes.js";
import { handleAiReviewRequest } from "./reviews/handler.js";
import { authenticateSession } from "./db/sessions.js";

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

      // // Existing API-key protected routes.
      // const protectedPaths = [
      //   "/debug/bindings",
      //   "/debug/instagram-account",
      //   "/debug/publishing-limit",
      //   "/debug/create-media",
      //   "/debug/media-status",
      //   "/debug/publish",
      //   "/api/media",
      //   "/api/publish",
      //   "/api/reviews",
      // ];
      // const isPublishJobPath = pathname.startsWith("/api/publish/");
      // const isProtected =
      //   protectedPaths.includes(pathname) || isPublishJobPath;

      // if (isProtected && !isAuthorized(request, env)) {
      //   return unauthorizedResponse();
      // }

      // 개발 및 진단용 API Key 보호 경로
      const debugProtectedPaths = [
        "/debug/bindings",
        "/debug/d1",
        "/debug/instagram-account",
        "/debug/publishing-limit",
        "/debug/create-media",
        "/debug/media-status",
        "/debug/publish",
      ];

      if (
        debugProtectedPaths.includes(pathname) &&
        !isAuthorized(request, env)
      ) {
        return unauthorizedResponse();
      }
      // 앱에서 사용하는 Session 인증 경로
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
      // 로컬 개발 전용 Session 인증 테스트
      if (pathname === "/debug/session-auth" && method === "GET") {
        // Production에서는 테스트 경로를 사용할 수 없도록 차단
        if (env.APP_ENV !== "development") {
          return new Response("Not Found", { status: 404 });
        }

        const session = await authenticateSession(request, env);

        if (!session) {
          return jsonResponse(
            {
              success: false,
              message: "Unauthorized.",
            },
            401
          );
        }

        return jsonResponse({
          success: true,
          message: "Session authenticated successfully.",
          session: {
            sessionId: session.sessionId,
            userId: session.userId,
            instagramUserId: session.instagramUserId,
            username: session.username,
          },
        });
      }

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
