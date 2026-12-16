import { statSync } from "node:fs";
import { Wait } from "testcontainers";
import { defaultOidcProviderImage } from "./BaseImages";
import { EndToEndTestContainer, EndToEndTestContainerOptions } from "./EndToEndTestContainer";

// Real Google hostnames pan-domain-authentication calls for its 2FA group check; the mock takes them over on the stack network.
const MOCKED_GOOGLE_API_HOSTNAMES = ["oauth2.googleapis.com", "admin.googleapis.com"];

export interface OidcProviderContainerOptions extends EndToEndTestContainerOptions {
  hostname: string;
  domain: string;
  userListPath: string;
  allowedRedirectUris: string[];
  clientId?: string;
  clientSecret?: string;
  /** Enables the mocked Google 2FA check API; users with `multifactor: true` are members of this group. */
  twoFactorAuthGroupId?: string;
  /** Local CA certificate that signs the mocked Google API's TLS certificate. */
  caRootCertFile?: string;
  /** Private key of the local CA. */
  caRootKeyFile?: string;
}

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

export class OidcProviderContainer extends EndToEndTestContainer {

  constructor({
    image = defaultOidcProviderImage(),
    name,
    network,
    hostname,
    domain,
    userListPath,
    allowedRedirectUris,
    clientId = "e2e-test-client",
    clientSecret = "e2e-test-secret",
    twoFactorAuthGroupId,
    caRootCertFile,
    caRootKeyFile,
  }: OidcProviderContainerOptions) {
    if (!hostname.trim()) {
      throw new Error("A hostname is required");
    }
    if (!domain.trim()) {
      throw new Error("A domain is required");
    }
    if (!userListPath.trim()) {
      throw new Error("A users file is required");
    }
    if (!statSync(userListPath, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Users file not found: ${userListPath}`);
    }
    if (allowedRedirectUris.length === 0 || allowedRedirectUris.some((uri) => !uri.trim() || uri.includes(","))) {
      throw new Error("At least one redirect URI is required; none may be blank or contain a comma");
    }
    if (twoFactorAuthGroupId !== undefined) {
      if (!twoFactorAuthGroupId.trim()) {
        throw new Error("twoFactorAuthGroupId must not be blank");
      }
      if (!caRootCertFile || !isFile(caRootCertFile)) {
        throw new Error(`caRootCertFile is required with twoFactorAuthGroupId; not found: ${caRootCertFile}`);
      }
      if (!caRootKeyFile || !isFile(caRootKeyFile)) {
        throw new Error(`caRootKeyFile is required with twoFactorAuthGroupId; not found: ${caRootKeyFile}`);
      }
    }
    const issuer = `https://${hostname}.${domain}`;
    const port = 8080;
    const mockGoogleApiPort = 443;
    const containerUsersFile = "/etc/oidc-provider/users.json";
    const containerCaRootPath = "/etc/local-ca";
    super({ image, name, network });

    this.withLabels({
        "devcontainer.hostname": hostname,
        "devcontainer.application.port": String(port),
        "chekov.aliases": hostname,
        // Chekov ignores the plain alias label once the 2FA mock exposes a second port.
        [`chekov.aliases.${port}`]: hostname,
      })
      .withEnvironment({
        OIDC_PORT: String(port),
        OIDC_ISSUER: issuer,
        OIDC_CLIENT_ID: clientId,
        OIDC_CLIENT_SECRET: clientSecret,
        OIDC_REDIRECT_URIS: allowedRedirectUris.join(","),
        OIDC_USERS_FILE: containerUsersFile,
      })
      .withCopyFilesToContainer([{
        source: userListPath,
        target: containerUsersFile,
        mode: 0o444,
      }])
      .withExposedPorts(port)
      .withWaitStrategy(
        Wait.forHttp("/.well-known/openid-configuration", port).forStatusCode(200),
      )
      .withStartupTimeout(2 * 60 * 1000);

    if (twoFactorAuthGroupId && caRootCertFile && caRootKeyFile) {
      this.withEnvironment({
          MOCK_TWO_FACTOR_AUTH_GROUP_ID: twoFactorAuthGroupId,
          MOCK_GOOGLE_API_HOSTNAMES: MOCKED_GOOGLE_API_HOSTNAMES.join(","),
          MOCK_GOOGLE_API_CAROOT: containerCaRootPath,
          MOCK_GOOGLE_API_PORT: String(mockGoogleApiPort),
        })
        // Copied rather than bind-mounted so the image's non-root user can read the key.
        .withCopyFilesToContainer([
          { source: caRootCertFile, target: `${containerCaRootPath}/rootCA.pem`, mode: 0o444 },
          { source: caRootKeyFile, target: `${containerCaRootPath}/rootCA-key.pem`, mode: 0o444 },
        ])
        .withExposedPorts(mockGoogleApiPort)
        .withNetworkAliases(...MOCKED_GOOGLE_API_HOSTNAMES)
        .withWaitStrategy(Wait.forAll([
          Wait.forHttp("/.well-known/openid-configuration", port).forStatusCode(200),
          Wait.forHttp("/healthcheck", mockGoogleApiPort).usingTls().allowInsecure().forStatusCode(200),
        ]));
    }
  }
}
