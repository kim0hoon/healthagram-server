import { UPLOAD_PREFIX } from "../config.js";

// R2 public URL builder.
export function getPublicImageUrl(env, key) {
  const baseUrl = env.R2_PUBLIC_BASE_URL;

  if (!baseUrl) {
    throw new Error("R2_PUBLIC_BASE_URL is missing.");
  }

  return `${baseUrl.replace(/\/+$/, "")}/${key
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
}
