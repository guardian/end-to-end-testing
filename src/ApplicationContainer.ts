import { PortWithOptionalBinding, getContainerPort, Wait } from "testcontainers";
import { BindMount } from "testcontainers/build/types";
import { posix } from "node:path";
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { defaultApplicationImage } from "./BaseImages";
import { EndToEndTestContainer, EndToEndTestContainerOptions } from "./EndToEndTestContainer";

export type ExposedPortWithHostNames = { port: PortWithOptionalBinding; hostNames?: string[] };

// Real Google hostnames pan-domain-authentication calls for its 2FA group check, redirected to the mock.
export const MOCKED_GOOGLE_API_HOSTNAMES = ["oauth2.googleapis.com", "admin.googleapis.com"];

export interface ApplicationContainerOptions extends EndToEndTestContainerOptions {
  exposedPorts: ExposedPortWithHostNames[];
  healthCheckPort: number;
  healthCheckPath: string;
  projectHostPath: string;
  projectExcludePaths?: string[];
  projectContainerPath: string;
  caRootCertFile?: string;
  baseDomain?: string;
  /** IP address of an OidcProviderContainer serving the mocked Google 2FA check API. */
  mockedTwoFactorCheckApi?: string;
  coursierCacheDir?: string;
  ivyCacheDir?: string;
  npmCacheDir?: string;
  aptCacheDir?: string;
}

export class ApplicationContainer extends EndToEndTestContainer {

  constructor(
    {
      image = defaultApplicationImage(),
      name,
      network,
      exposedPorts,
      healthCheckPort,
      healthCheckPath,
      projectHostPath,
      projectExcludePaths,
      projectContainerPath,
      caRootCertFile,
      baseDomain,
      mockedTwoFactorCheckApi,
      coursierCacheDir,
      ivyCacheDir,
      npmCacheDir,
      aptCacheDir
    }: ApplicationContainerOptions,
  ) {
    const containerCaRootPath = "/etc/local-ca";
    super({ image, name, network });
    const resolvedCoursierCacheDir = this.resolveCacheDir(coursierCacheDir, "DEVENV_COURSIER_CACHE_MOUNT_DIR", "/mnt/coursier-cache");
    console.log(`Coursier cache directory: ${resolvedCoursierCacheDir ?? "(none)"}`);
    const resolvedIvyCacheDir = this.resolveCacheDir(ivyCacheDir, "DEVENV_IVY_CACHE_MOUNT_DIR", "/mnt/ivy-cache");
    console.log(`Ivy cache directory: ${resolvedIvyCacheDir ?? "(none)"}`);
    const cacheMounts = [
      [projectHostPath, projectContainerPath],
      [resolvedCoursierCacheDir, "/root/.cache/coursier/v1"],
      [resolvedIvyCacheDir, "/root/.ivy2/cache"],
      [npmCacheDir, "/root/.npm/_cacache"],
      [aptCacheDir, "/var/cache/apt/archives"],
    ] as const;
    const bindMounts: BindMount[] = [];
    for (const [source, target] of cacheMounts) {
      if (source) {
        bindMounts.push({ source, target, mode: "rw" });
      }
    }

    this.withDefaultBindMounts(bindMounts)
      .withExposedPorts(...exposedPorts.map(p => p.port))
      // Allows for compiling the application on first start.
      .withStartupTimeout(10 * 60 * 1000)
      .withWorkingDir(projectContainerPath)
      .withTmpFs(Object.fromEntries(
          (projectExcludePaths ?? []).map((path) => [
            posix.resolve(projectContainerPath, path),
            "rw,exec",
          ])
        )
      )
      .withLabels(this.routeLabels(exposedPorts))
      .withWaitStrategy(
        Wait.forHttp(healthCheckPath, healthCheckPort).forStatusCode(200),
      )
      .withEnvironment({"CAROOT": containerCaRootPath});

    if (baseDomain) {
      this.withExtraHosts([{ host: "host.docker.internal", ipAddress: "host-gateway" }])
        .withEnvironment({ BASE_DOMAIN: baseDomain });
    }

    if (mockedTwoFactorCheckApi) {
      if (!isIP(mockedTwoFactorCheckApi)) {
        throw new Error(`mockedTwoFactorCheckApi must be an IP address: ${mockedTwoFactorCheckApi}`);
      }
      this.withExtraHosts(MOCKED_GOOGLE_API_HOSTNAMES.map((host) => ({ host, ipAddress: mockedTwoFactorCheckApi })));
    }

    if (caRootCertFile) {
      this.withCopyFilesToContainer([
        {
          source: caRootCertFile,
          target: `${containerCaRootPath}/rootCA.pem`,
        }
      ]);
    }
  }

  private resolveCacheDir(cacheDir: string | undefined, envVar: string, defaultDir: string): string | undefined {
    if (cacheDir) {
      return cacheDir;
    }
    if (process.env[envVar]) {
      return process.env[envVar];
    }
    return existsSync(defaultDir) ? defaultDir : undefined;
  }

  private routeLabels(exposedPorts: ExposedPortWithHostNames[]): Record<string, string> {
    const namedPorts = exposedPorts.filter(p => p.hostNames && p.hostNames.length > 0);
    const namedPortsWithAliases = exposedPorts.filter(p => p.hostNames && p.hostNames.length > 1);
    const metadataLabels: Record<string, string> = namedPorts.length > 0 ? {
      'devcontainer.metadata': JSON.stringify([{
        forwardPorts: namedPorts.map(p => getContainerPort(p.port)),
        portsAttributes: Object.fromEntries(
          namedPorts.map(p => [getContainerPort(p.port), { label: p.hostNames![0] }]),
        ),
      }]),
    } : {};
    const aliasLabels: Record<string, string> = Object.fromEntries(
      namedPortsWithAliases.map(p => [`chekov.aliases.${getContainerPort(p.port)}`, p.hostNames!.join(",")]),
    );

    return {
      ...metadataLabels,
      ...aliasLabels,
    };
  }
}
