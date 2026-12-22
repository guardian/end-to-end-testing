# @guardian/end-to-end-testing

## 0.7.0

### Minor Changes

- c15ea46: Make port number of MockApiContainer configurable

## 0.6.1

### Patch Changes

- 7582c9a: enforce https in OIDC sign-in form

## 0.6.0

### Minor Changes

- 151b463: Add opt-in HTTP readiness polling and Docker exit monitoring for already-started containers. Callers can cancel readiness checks without changing the default `ApplicationContainer` startup behavior.

## 0.5.0

### Minor Changes

- 8406d91: Add an OIDC provider image.
- a166b98: Mock pan-domain-authentication's Google 2FA group check in the OIDC provider image.
- 8406d91: Add OIDC provider container class `OidcProviderContainer`.

## 0.4.1

### Patch Changes

- e2bace8: Preserve each startup step's own error in diagnostics during parallel e2e startup.

## 0.4.0

### Minor Changes

- c482cb2: Add config for Chekov routing. Add container classes for Chekov, Mocked API and Local AWS services.
- 84ce933: Add `baseDomain` option to ApplicationContainer to resolve `*.<baseDomain>` to the Docker host
- 3fc8193: Add shared e2e stack diagnostics, owned Testcontainers resource cleanup, and a Listr2 startup and cleanup runner with plain and live progress output.

### Patch Changes

- 338b4c4: Add default values for Ivy / Coursier cache directories

## 0.3.0

### Minor Changes

- 5e9c20a: Support more options in ApplicationContainer

## 0.2.0

### Minor Changes

- 11e8ff8: Default ApplicationContainer to the published image tagged with the SHA-256 hash of the package's application Dockerfile. Explicit image references still take precedence.

### Patch Changes

- 85d8c32: Initial version
