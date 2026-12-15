const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { ApplicationContainer, OidcProviderContainer } = require("@guardian/end-to-end-testing");

const network = { getId: () => "network-id", getName: () => "network" };

function tempFiles(testContext, ...names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-containers-"));
  testContext.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return names.map((name) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "{}");
    return file;
  });
}

function oidcOptions(userListPath) {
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
  const container = new OidcProviderContainer(oidcOptions(users));

  assert.equal(container.environment.OIDC_PORT, "8080");
  assert.equal(container.environment.MOCK_TWO_FACTOR_AUTH_GROUP_ID, undefined);
  assert.deepEqual(container.exposedPorts, [8080]);
});

test("the OIDC provider runs the 2FA check mock with the local CA", (testContext) => {
  const [users, cert, key] = tempFiles(testContext, "users.json", "rootCA.pem", "rootCA-key.pem");
  const container = new OidcProviderContainer({
    ...oidcOptions(users),
    twoFactorAuthGroupId: "2fa@example.com",
    caRootCertFile: cert,
    caRootKeyFile: key,
  });

  assert.equal(container.environment.MOCK_TWO_FACTOR_AUTH_GROUP_ID, "2fa@example.com");
  assert.equal(container.createOpts.Labels["chekov.aliases.8080"], "oidc");
  assert.equal(container.environment.MOCK_GOOGLE_API_HOSTNAMES, "oauth2.googleapis.com,admin.googleapis.com");
  assert.equal(container.environment.MOCK_GOOGLE_API_CAROOT, "/etc/local-ca");
  assert.deepEqual(container.exposedPorts, [8080, 443]);
  assert.deepEqual(
    container.filesToCopy.filter(({ target }) => target.startsWith("/etc/local-ca/")),
    [
      { source: cert, target: "/etc/local-ca/rootCA.pem", mode: 0o444 },
      { source: key, target: "/etc/local-ca/rootCA-key.pem", mode: 0o444 },
    ],
  );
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

test("an application resolves the 2FA check API hostnames to the mock", () => {
  const options = {
    image: "app:test",
    name: "app",
    network,
    exposedPorts: [{ port: 9000 }],
    healthCheckPort: 9000,
    healthCheckPath: "/healthcheck",
    projectHostPath: os.tmpdir(),
    projectContainerPath: "/app",
    baseDomain: "local.example.com",
  };
  const container = new ApplicationContainer({ ...options, mockedTwoFactorCheckApi: "172.18.0.5" });

  assert.deepEqual(container.hostConfig.ExtraHosts, [
    "host.docker.internal:host-gateway",
    "oauth2.googleapis.com:172.18.0.5",
    "admin.googleapis.com:172.18.0.5",
  ]);
  assert.throws(() => new ApplicationContainer({ ...options, mockedTwoFactorCheckApi: "oidc" }), /must be an IP address/);
});
