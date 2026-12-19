// Checks whether the resources required by the per-user publishing flow exist.
// The app no longer uses the global META_ACCESS_TOKEN secret for publishing.
export function hasPublishingBindings(env) {
  return !!(
    env.DB &&
    env.META_TOKEN_ENCRYPTION_KEY &&
    env.HEALTHAGRAM_MEDIA &&
    env.R2_PUBLIC_BASE_URL
  );
}