import { statSync } from "node:fs";
import { Wait } from "testcontainers";
import { defaultOidcProviderImage } from "./BaseImages";
import { EndToEndTestContainer, EndToEndTestContainerOptions } from "./EndToEndTestContainer";

export interface OidcProviderContainerOptions extends EndToEndTestContainerOptions {
  hostname: string;
  domain: string;
  userListPath: string;
  allowedRedirectUris: string[];
  clientId?: string;
  clientSecret?: string;
}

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
    const issuer = `https://${hostname}.${domain}`;
    const port = 80;
    const containerUsersFile = "/etc/oidc-provider/users.json";
    super({ image, name, network });

    this.withLabels({
        "devcontainer.hostname": hostname,
        "devcontainer.application.port": String(port),
        "chekov.aliases": hostname,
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
  }
}
