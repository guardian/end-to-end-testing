import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { StartedNetwork } from "testcontainers";

import { MockApiContainer, OidcProviderContainer, type OidcProviderContainerOptions } from "@guardian/end-to-end-testing";

const network = { getId: () => "network-id", getName: () => "network" } as StartedNetwork;

// Protected GenericContainer state that the assertions inspect.
interface ContainerInternals {
  environment: Record<string, string>;
  createOpts: { Labels?: Record<string, string>; Cmd?: string[] };
  exposedPorts: unknown[];
  networkAliases: string[];
  filesToCopy: { source: string; target: string; mode?: number }[];
}

function createOidcProvider(options: OidcProviderContainerOptions) {
  return new OidcProviderContainer(options) as unknown as ContainerInternals;
}

function tempFiles(testContext: TestContext, ...names: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-containers-"));
  testContext.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return names.map((name) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "{}");
    return file;
  });
}

function oidcOptions(userListPath: string): OidcProviderContainerOptions {
  return {
    image: "oidc:test",
    name: "oidc",
    network,
    hostname: "oidc",
    domain: "local.example.com",
    userListPath,
    allowedRedirectUris: ["https://app.local.example.com/oauthCallback"],
  };
}

test("the OIDC provider serves on port 8080 without the 2FA check mock by default", (testContext) => {
  const [users] = tempFiles(testContext, "users.json");
  const container = createOidcProvider(oidcOptions(users));

  assert.equal(container.environment.OIDC_PORT, "8080");
  assert.equal(container.environment.MOCK_TWO_FACTOR_AUTH_GROUP_ID, undefined);
  assert.deepEqual(container.exposedPorts, [8080]);
});

test("the OIDC provider runs the 2FA check mock with the local CA", (testContext) => {
  const [users, cert, key] = tempFiles(testContext, "users.json", "rootCA.pem", "rootCA-key.pem");
  const container = createOidcProvider({
    ...oidcOptions(users),
    twoFactorAuthGroupId: "2fa@example.com",
    caRootCertFile: cert,
    caRootKeyFile: key,
  });

  assert.equal(container.environment.MOCK_TWO_FACTOR_AUTH_GROUP_ID, "2fa@example.com");
  assert.equal(container.createOpts.Labels?.["chekov.aliases.8080"], "oidc");
  assert.equal(container.environment.MOCK_GOOGLE_API_HOSTNAMES, "oauth2.googleapis.com,admin.googleapis.com");
  assert.equal(container.environment.MOCK_GOOGLE_API_CAROOT, "/etc/local-ca");
  assert.deepEqual(container.exposedPorts, [8080, 443]);
  assert.deepEqual(container.networkAliases, ["oauth2.googleapis.com", "admin.googleapis.com"]);
  assert.deepEqual(
    container.filesToCopy.filter(({ target }) => target.startsWith("/etc/local-ca/")),
    [
      { source: cert, target: "/etc/local-ca/rootCA.pem", mode: 0o444 },
      { source: key, target: "/etc/local-ca/rootCA-key.pem", mode: 0o444 },
    ],
  );
});

test("the mock API honours a custom port, templating and multiple hostnames", () => {
  const container = new MockApiContainer({
    image: "wiremock:test",
    name: "mock-api",
    network,
    fixtureDir: "/fixtures",
    hostnames: ["api.example.com", "other.example.com"],
    port: 8443,
    templating: true,
  }) as unknown as ContainerInternals;

  assert.deepEqual(container.exposedPorts, [8443]);
  assert.equal(container.createOpts.Labels?.["devcontainer.hostname"], "api.example.com");
  assert.equal(container.createOpts.Labels?.["devcontainer.application.port"], "8443");
  assert.equal(container.createOpts.Labels?.["chekov.aliases"], "api.example.com,other.example.com");
  assert.deepEqual(container.createOpts.Cmd, [
    "--root-dir", "/wiremock-root", "--port", "8443", "--verbose", "--local-response-templating",
  ]);
});

test("the 2FA check mock requires both CA files", (testContext) => {
  const [users, cert] = tempFiles(testContext, "users.json", "rootCA.pem");

  assert.throws(() => new OidcProviderContainer({
    ...oidcOptions(users), twoFactorAuthGroupId: "2fa@example.com", caRootCertFile: cert,
  }), /caRootKeyFile is required/);
  assert.throws(() => new OidcProviderContainer({
    ...oidcOptions(users), twoFactorAuthGroupId: "2fa@example.com", caRootKeyFile: cert,
  }), /caRootCertFile is required/);
});
