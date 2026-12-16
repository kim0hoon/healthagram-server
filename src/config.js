// Healthagram Worker configuration constants.
// Secret values are intentionally loaded from the Worker environment.
export const META_CLIENT_ID = "2145674622749995";
export const META_CONFIG_ID = "2021340082584449";
export const META_REDIRECT_URI =
  "https://healthagram-auth.gns9460.workers.dev/auth/meta/callback";

export const GRAPH_API_VERSION = "v26.0";
export const IG_USER_ID = "17841449988686702";

export const TEST_IMAGE_URL =
  "https://pub-3bd233533b154530a32e5ad69df81fa4.r2.dev/healthagram-test.png";

export const MAX_IMAGE_SIZE = 8 * 1024 * 1024;
export const MAX_CAPTION_LENGTH = 2200;
export const JOB_TTL_SECONDS = 60 * 60 * 24;
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

export const UPLOAD_PREFIX = "uploads/";
export const JOB_PREFIX = "publish-job:";

export const MAX_REVIEW_REQUEST_SIZE = 64 * 1024;
export const MAX_REVIEW_SPLITS = 100;
export const MAX_PREVIOUS_RECORD_COUNT = 5;
