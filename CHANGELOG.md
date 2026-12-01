# @guardian/end-to-end-testing

## 0.4.0

### Minor Changes

- c482cb2: Add config for Chekov routing. Add container classes for Chekov, Mocked API and Local AWS services.
- 84ce933: Add `baseDomain` option to ApplicationContainer to resolve `*.<baseDomain>` to the Docker host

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
