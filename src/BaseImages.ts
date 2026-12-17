// A function so the tag is read from the environment when the container is constructed, not at import time.
export const defaultApplicationImage = () =>
  `ghcr.io/guardian/end-to-end-testing/application:${process.env.APPLICATION_IMAGE_TAG}`;

export const defaultOidcProviderImage = () =>
  `ghcr.io/guardian/end-to-end-testing/oidc-provider:${process.env.OIDC_PROVIDER_IMAGE_TAG}`;

export const DEFAULT_CHEKOV_IMAGE =
  "ghcr.io/guardian/chekov/nginx:sha-6e37149a791c0025288eb6c2a97d8ac3fd2faa81";

export const DEFAULT_LOCAL_AWS_IMAGE = "localstack/localstack:4";

export const DEFAULT_MOCK_API_IMAGE = "wiremock/wiremock:3.13.2";
