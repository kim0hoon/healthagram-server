// Checks whether the configured publishing resources are available.
export function hasPublishingBindings(env) {
  return !!(
    env.META_ACCESS_TOKEN &&
    env.HEALTHAGRAM_MEDIA &&
    env.R2_PUBLIC_BASE_URL &&
    env.OAUTH_STATE
  );
}
