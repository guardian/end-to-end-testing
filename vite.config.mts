import { defineConfig } from "vite";
import { devImageTags } from "./scripts/image-tags.mts";

const devTags = devImageTags();

const tag = process.env.APPLICATION_IMAGE_TAG ?? devTags["application-tag"];
if (!/^(?:sha-[0-9a-f]{40}|dev-[0-9a-f]{64})$/.test(tag)) {
  throw new Error("Expected APPLICATION_IMAGE_TAG to be sha-<commit SHA> or dev-<image input hash>");
}

const oidcProviderTag = process.env.OIDC_PROVIDER_IMAGE_TAG ?? devTags["oidc-provider-tag"];
if (!/^(?:sha-[0-9a-f]{40}|dev-[0-9a-f]{64})$/.test(oidcProviderTag)) {
  throw new Error("Expected OIDC_PROVIDER_IMAGE_TAG to be sha-<commit SHA> or dev-<image input hash>");
}

export default defineConfig({
  define: {
    "process.env.APPLICATION_IMAGE_TAG": JSON.stringify(tag),
    "process.env.OIDC_PROVIDER_IMAGE_TAG": JSON.stringify(oidcProviderTag),
  },
  build: {
    target: "node22",
    ssr: true,
    lib: { entry: "src/index.ts", formats: ["cjs"], fileName: () => "index.js" },
    rolldownOptions: { external: ["listr2", "testcontainers"] },
  },
});