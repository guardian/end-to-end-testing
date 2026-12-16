import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const containerImages = fileURLToPath(new URL("../container-images/", import.meta.url));

function contextFiles(dir: string): string[] {
  return readdirSync(`${containerImages}${dir}`, { withFileTypes: true })
    .filter((entry) => entry.name !== "node_modules")
    .flatMap((entry) => {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return contextFiles(path);
      return entry.isFile() ? [path] : [];
    })
    .sort();
}

function devImageTag(dockerfile: string, context: string): string {
  const digest = createHash("sha256");
  for (const file of [dockerfile, ...contextFiles(context)]) {
    digest.update(`${file}\0`);
    digest.update(createHash("sha256").update(readFileSync(`${containerImages}${file}`)).digest());
  }
  return `dev-${digest.digest("hex")}`;
}

export function devImageTags(): Record<"application-tag" | "oidc-provider-tag", string> {
  return {
    "application-tag": devImageTag("application.Dockerfile", "application"),
    "oidc-provider-tag": devImageTag("oidc-provider.Dockerfile", "oidc-provider"),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [name, tag] of Object.entries(devImageTags())) {
    console.log(`${name}=${tag}`);
  }
}
