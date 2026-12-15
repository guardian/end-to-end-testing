import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const containerImages = new URL("../container-images/", import.meta.url);

// Keep in sync with what the Dockerfile copies into the image.
export const OIDC_PROVIDER_IMAGE_INPUTS = [
  "oidc-provider.Dockerfile",
  "oidc-provider/.dockerignore",
  "oidc-provider/app.ts",
  "oidc-provider/find-account.ts",
  "oidc-provider/make-provider.ts",
  "oidc-provider/mock-google-api.ts",
  "oidc-provider/package-lock.json",
  "oidc-provider/package.json",
  "oidc-provider/tsconfig.json",
];

export function imageInputHash(files) {
  const digest = createHash("sha256");
  for (const file of files) {
    digest.update(createHash("sha256").update(readFileSync(new URL(file, containerImages))).digest());
  }
  return digest.digest("hex");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(imageInputHash(OIDC_PROVIDER_IMAGE_INPUTS));
}
