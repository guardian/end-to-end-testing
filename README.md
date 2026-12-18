# end-to-end-testing
Provide reusable code and docker images to help set up a local stack for end-to-end testing

## Application Image

[container-images/application.Dockerfile](container-images/application.Dockerfile)
is a base image for running an application under test in an end-to-end stack:
Ubuntu with build essentials and [mise](https://mise.jdx.dev/) for installing
the application's toolchain. It contains no application code.

The project must have a `.tool-versions` file in its root directory. Use that
directory as the container's working directory. For `ApplicationContainer`,
set `projectContainerPath` to the project root inside the container.

If the application needs the optional local CA in its JVM trust store, declare
Java in `.tool-versions`. The entrypoint runs `mise install` before
`mkcert -install`. If Java is not yet installed when `mkcert` runs, it may not
add the CA to the JVM trust store.

The image has no default command. Set `CMD` in a derived image, pass a command
to `docker run`, or use `.withCommand([...])` on `ApplicationContainer`.

On every push to `main`, CI tags the image `sha-<full-commit-id>` using the
pushed commit. Other runs use `dev-<image-input-hash>`, derived
from the Dockerfile and its build context, [container-images/application](container-images/application). For either tag,
CI skips publication if GHCR confirms it exists; otherwise it builds and pushes
for `linux/amd64` and `linux/arm64`. Fork and Dependabot PRs do not publish.

The image workflow returns the tag to CI, which passes it to package builds
through `APPLICATION_IMAGE_TAG`. Vite embeds this value in the library bundle;
consumers do not need to set it. Local builds without that variable use the
same `dev-` tag as CI, computed by [scripts/image-tags.mts](scripts/image-tags.mts):
SHA-256 over the Dockerfile and every file in the build context except
`node_modules`, by path and content. This is not an image digest:
rebuilding the same inputs can pick up updated base images or tools. Run
`node scripts/image-tags.mts` to print both images' `dev-` tags.

Publishing uses `GITHUB_TOKEN` with `packages: write`. Enable Actions and package
creation for the repository. The published image is public, so Docker and
Testcontainers can pull it without authentication both locally and in CI.

### Local Image Build

From the repository root, with Docker BuildKit available:

```sh
docker build -f container-images/application.Dockerfile -t end-to-end-testing/application:local container-images/application
```

## OIDC Provider Image

[container-images/oidc-provider.Dockerfile](container-images/oidc-provider.Dockerfile)
packages a small [oidc-provider](https://github.com/panva/node-oidc-provider)
server, extracted from Grid's `dev/oidc-provider`, for local development and
end-to-end tests only. The source is in [container-images/oidc-provider](container-images/oidc-provider).
Any login matching a configured user's email is accepted without a password.

It is configured with environment variables, all required:

| Variable | Description |
| --- | --- |
| `OIDC_PORT` | Listening port. |
| `OIDC_ISSUER` | Issuer URL. |
| `OIDC_CLIENT_ID` | The single registered client's ID. |
| `OIDC_CLIENT_SECRET` | The client's secret. |
| `OIDC_REDIRECT_URIS` | Comma-separated redirect URIs allowed for the client. |
| `OIDC_USERS_FILE` | Path to a JSON array of `{ email, firstName, lastName, multifactor? }`. |

Setting `MOCK_TWO_FACTOR_AUTH_GROUP_ID` also starts a mock of the Google APIs that
[pan-domain-authentication](https://github.com/guardian/pan-domain-authentication)
calls for its 2FA group check, so no request reaches Google and no real Google
credentials are needed: `POST /token` returns a dummy access token, and
`GET /admin/directory/v1/groups/{group}/hasMember/{email}` reports membership for
users with `multifactor: true` when `{group}` matches. It serves HTTPS with a
certificate that `openssl` issues at startup from the local CA, and then needs:

| Variable | Description |
| --- | --- |
| `MOCK_GOOGLE_API_HOSTNAMES` | Comma-separated hostnames for the mock's certificate. |
| `MOCK_GOOGLE_API_CAROOT` | Directory holding the local CA's `rootCA.pem` and `rootCA-key.pem`. |
| `MOCK_GOOGLE_API_PORT` | HTTPS listening port. |

It is published like the application image, under
`ghcr.io/guardian/end-to-end-testing/oidc-provider`. Its `dev-` tag is computed
the same way, over the Dockerfile and [container-images/oidc-provider](container-images/oidc-provider).
The package embeds the tag
through `OIDC_PROVIDER_IMAGE_TAG`.

```sh
docker build -f container-images/oidc-provider.Dockerfile -t end-to-end-testing/oidc-provider:local container-images/oidc-provider
```

Use `OidcProviderContainer` to run it in a stack:

```typescript
import { OidcProviderContainer } from "@guardian/end-to-end-testing";

const oidc = await new OidcProviderContainer({
  name: "oidc",
  network,
  hostname: "oidc",
  domain: "local.dev-gutools.co.uk",
  clientId: "client",
  clientSecret: "secret",
  allowedRedirectUris: ["https://media-auth.local.dev-gutools.co.uk/oauthCallback"],
  userListPath: "dev/config/users.json",
}).start();
```

`userListPath` is a host path to a JSON array of `{ email, firstName, lastName, multifactor? }`;
it is copied into the container at startup. The issuer is `https://<hostname>.<domain>`.
The container listens on port 8080 and waits for `/.well-known/openid-configuration` to return 200.
The provider trusts `X-Forwarded-*` headers, so it can sit behind Chekov.

To let an application run pan-domain-authentication's 2FA check against the mock,
set `twoFactorAuthGroupId` with the local CA's `caRootCertFile` and `caRootKeyFile`:

```typescript
const oidc = await new OidcProviderContainer({
  // ...as above
  twoFactorAuthGroupId: "mock-2fa-group@example.invalid",
  caRootCertFile: "/path/to/mkcert/rootCA.pem",
  caRootKeyFile: "/path/to/mkcert/rootCA-key.pem",
}).start();
```

The container then takes the hostnames of the Google Directory API (and its OAuth
token endpoint) as network aliases, so every container on the same network reaches
the mock instead of Google. Run at most one such container per network.

The CA files are copied into the container, readable by its non-root user. The
mock listens on port 443, and the container also waits for its `/healthcheck`.
The application must trust the local CA, e.g. through its `caRootCertFile`.
The application's pan-domain settings can point panda at a throwaway signing key,
since the mock never verifies it; no real Google credentials are involved.

## TypeScript Package

Requires Node.js 22.22 or newer. From the repository root:

```sh
npm ci
npm test
npm pack
```

The tarball contains JavaScript and TypeScript declarations. Install that
tarball in a consuming project alongside `testcontainers@^12.2.1`.

### Stack Startup and Cleanup

Use these helpers to run the local services your end-to-end tests depend on.
Your project decides which services to start and what to clean up.

- `createStackDiagnostics()` records progress and saves logs for debugging.
- `createStackResourceTracker()` tracks the containers and network owned by the current run.
- `createStartupTaskRunner()` and `createCleanupTaskRunner()` run tasks in order
  or in parallel.

Pass your log directory to `createStackDiagnostics`, typically `e2e-tests/target/logs`.
Stack progress goes to `stack.log` in a timestamped directory. Attach build
output with `diagnostics.capture("builds", name, stream)` to write `builds/<name>.log`.
The tracked container starter shown below attaches container logs for you. If
you start a container directly, attach a log consumer before calling `.start()`:

```typescript
container.withLogConsumer((stream) => diagnostics.capture("containers", "app", stream));
```

This writes `containers/app.log`. Register generated credentials with `addSecrets`
before logging them; redaction is best-effort, so avoid logging real credentials.

Use `diagnostics.createExtraLogDirectory(name)` to create an `extra/<name>/`
directory for logs a service writes directly to files. For example, pass
`diagnostics.createExtraLogDirectory("chekov")` as Chekov's `logsDir` to save
its files under `extra/chekov/` in the current run's log directory. The helper
does not redact these files; review them before uploading them as artifacts.

Run only one live task list at a time per process. Tasks within that list can
still run in parallel. CI and non-TTY runs use plain output. Set
`E2E_PROGRESS=plain` to disable the live tree, or `E2E_DEBUG=1` to also stream
captured output to the terminal.

Define startup tasks with `step`, `sequence`, and `parallel`. In this example,
the project supplies `appContainer(network)`, a configured Testcontainers
container that hasn't started yet. The tracked starter attaches logging and
labels the attempt so it can be cleaned up even if startup fails.

```typescript
import {
  createStackDiagnostics, createStackResourceTracker, createStartupTaskRunner,
  createTrackedContainerStarter, sequence,
} from "@guardian/end-to-end-testing";
import { Network, type StartedNetwork } from "testcontainers";

const diagnostics = createStackDiagnostics("e2e-tests/target/logs");
const resources = createStackResourceTracker();
const startup = new AbortController();
const startContainer = createTrackedContainerStarter(resources, diagnostics, startup.signal);
const { step, run } = createStartupTaskRunner<{ network?: StartedNetwork }>(diagnostics, startup);

const startupTasks = [sequence("Startup", [
  step("create:network", async (ctx) => {
    ctx.network = await resources.startNetwork(() => new Network().start());
  }),
  step("start:app", async ({ network }) => {
    if (!network) throw new Error("Expected the stack network");
    await startContainer("app", appContainer(network));
  }),
])];
```

The next example runs these tasks and shows how to clean up if startup fails.

The tracker registers failed-start cleanup before starting the container. If
startup succeeds, it uses the returned handle's `stop()` during teardown.
The tracked starter replaces any existing log consumer on the container. Use
`resources.startContainer()` directly if you need custom logging or cleanup.
The tracker is the `resources` object returned by `createStackResourceTracker()`.
It records the containers and network for one run. Call `resources.startNetwork()`
at most once because the tracker holds only one network.

On failure or abort, startup skips pending steps and waits for started tasks to
settle. Entry points own signal handling and forward shutdown to the startup
controller. Pass `startup.signal` to work that can stop early, such as health checks.
The optional signal passed to `run` controls the interruption message in the tree.

After startup settles, use `ownedResourceSteps(resources)` to build steps that
stop tracked containers in parallel, then remove the network. Add any project
cleanup to the same list. Here `removeConfig` is a project-provided function
that can run even if startup failed before creating the config.

```typescript
import { createCleanupTaskRunner } from "@guardian/end-to-end-testing";

async function cleanupStack() {
  const { step, run, ownedResourceSteps } = createCleanupTaskRunner(diagnostics);

  try {
    const failures = await run([sequence("Cleanup", [
      ...ownedResourceSteps(resources),
      step("remove:config", removeConfig),
    ])], {});
    if (failures > 0) throw new Error(`Stack cleanup failed. See ${diagnostics.directory}/stack.log`);
  } finally {
    diagnostics.flush();
  }
}

let cleanup: Promise<void> | undefined;
const stop = () => cleanup ??= cleanupStack();

try {
  await run(startupTasks, {});
} catch (startupError) {
  await stop().catch((cleanupError) => diagnostics.error("cleanup:stack", cleanupError));
  throw startupError;
}
```

Call `stop()` from normal teardown too. The cached promise lets both paths use
the same cleanup run. Set `enabled: false` on a step or group to disable it.
The cleanup runner attempts every enabled step and returns the failure count.
Borrowed stacks, metadata, health checks, and image builds stay in the projects.

### Abortable HTTP Readiness

Use `waitForHttpReady` when an already-started app container needs time to become
healthy. It retries connection errors and unsuccessful responses until the
deadline, accepts any `2xx` status by default, and does not follow redirects
unless requested. Pass `acceptStatus: (status) => status === 200` for a stricter
check.

Use `withContainerExitWatch` around one or more readiness checks to report the
container's exit status instead of waiting for HTTP timeouts. Pass the signal it
provides to all of the watched work. The Docker wait is cancelled when that work
ends. The caller still owns container startup, task ordering, and cleanup.

```typescript
import { waitForHttpReady, withContainerExitWatch } from "@guardian/end-to-end-testing";

const url = `http://${container.getHost()}:${container.getMappedPort(9000)}/management/healthcheck`;
await withContainerExitWatch(container, { name: "app", signal: startup.signal }, (signal) =>
  waitForHttpReady(url, { signal, timeoutMs: 60_000 }));
```

These helpers do not change `ApplicationContainer` defaults or cancel the
initial Docker `start()` call.

### Publishing to npm

The package workflow builds the package on pull
requests and pushes to `main`. After those checks pass on `main`, Changesets
opens or updates a release pull request with version and changelog updates.
Merging that pull request publishes the new version to the public npm registry.
If the current version has never been published, a run on `main` with no pending
changesets can publish it directly.

For each package change, run `npm run changeset`, choose the version bump, and
commit the generated file alongside the change. `npm run release` builds and
publishes unpublished versions; it is normally run by CI.

### Snapshot Releases

Run `npm run changeset` and commit the generated changeset to a pull request
whose branch is in this repository. Add the `🐥 Canaries` label to the PR.
After the image and build jobs succeed, CI publishes a snapshot under npm's
`canary` tag without changing `latest`. Fork PRs and manual workflow runs do
not publish snapshots.

To install the most recently published canary:

```sh
npm install @guardian/end-to-end-testing@canary
```

To test a specific PR snapshot, install the exact `package@version` from the
workflow's PR comment. The `canary` tag can move when another PR publishes.
After publishing, CI removes the label; reapply it to request another snapshot.

### Usage

```typescript
import { ApplicationContainer } from "@guardian/end-to-end-testing";
import { Network } from "testcontainers";

const network = await new Network().start();
try {
  const app = await new ApplicationContainer({
    name: "app",
    exposedPorts: [9000],
    healthCheckPort: 9000,
    healthCheckPath: "/healthcheck",
    projectHostPath: "/path/to/app",
    projectContainerPath: "/app",
    projectExcludePaths: ["node_modules", "target"],
    caRootCertFile: "/path/to/rootCA.pem",
    coursierCacheDir: "/path/to/cache/coursier",
    ivyCacheDir: "/path/to/cache/ivy",
    npmCacheDir: "/path/to/cache/npm",
    aptCacheDir: "/path/to/cache/apt",
  })
    .withNetwork(network)
    .withNetworkAliases("app")
    .withCommand(["/app/start.sh"])
    .start();

  try {
    console.log(`http://${app.getHost()}:${app.getMappedPort(9000)}`);
  } finally {
    await app.stop();
  }
} finally {
  await network.stop();
}
```

Omit `image` to use the image tag embedded in the installed package,
or supply an explicit image reference to override it.
The image has no start command, so the caller supplies one,
along with any backing services the application needs on the network.

| Option | Required | Description |
| --- | --- | --- |
| `image` | No | Image reference; defaults to the tag embedded in the package. |
| `name` | Yes | Name of the application. |
| `exposedPorts` | Yes | Ports to expose from the container. |
| `healthCheckPort` | Yes | Port polled for readiness. |
| `healthCheckPath` | Yes | HTTP path polled for readiness; must return 200. |
| `projectHostPath` | Yes | Project root on the host, bind-mounted read-write. |
| `projectContainerPath` | Yes | Mount target for the project root and the container's working directory. Must contain `.tool-versions`. |
| `projectExcludePaths` | No | Container paths, either absolute or relative to `projectContainerPath`, masked with empty tmpfs mounts, so host build output (e.g. `node_modules`, `target`) is not shared with the container. |
| `caRootCertFile` | No | Host path to a local CA `rootCA.pem`. It is copied into the container and installed with `mkcert -install` at startup. |
| `baseDomain` | No | Resolves `<baseDomain>` and all its subdomains to the Docker host (`host-gateway`) via a dnsmasq resolver inside the container; other names resolve as usual. |
| `coursierCacheDir` | No | Host directory bind-mounted at `/root/.cache/coursier/v1`. If omitted, uses the `DEVENV_COURSIER_CACHE_MOUNT_DIR` environment variable, otherwise `/mnt/coursier-cache` if it exists. |
| `ivyCacheDir` | No | Host directory bind-mounted at `/root/.ivy2/cache`. If omitted, uses the `DEVENV_IVY_CACHE_MOUNT_DIR` environment variable, otherwise `/mnt/ivy-cache` if it exists. |
| `npmCacheDir` | No | Host directory bind-mounted at `/root/.npm/_cacache`. |
| `aptCacheDir` | No | Host directory bind-mounted at `/var/cache/apt/archives`. |

The cache directories persist downloads between runs to speed up startup.

`ApplicationContainer` extends `GenericContainer`, so network, environment,
bind mounts, log consumers, and other Testcontainers options remain available.
Bind mounts passed to `.withBindMounts()` are added alongside the project and
cache mounts; as in Testcontainers, each call replaces the extra mounts from any
previous call, so pass them all in one call.

`ApplicationContainer` pulls the specified image rather than building it,
exposes the given ports, and waits up to ten minutes for HTTP 200 from the
given health-check path and port.

