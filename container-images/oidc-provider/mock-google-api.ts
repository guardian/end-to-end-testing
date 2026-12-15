// Stands in for the Google endpoints pan-domain-authentication calls to check a user's 2FA group membership.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { User } from "./find-account.ts";

const HAS_MEMBER_PATH = /^\/admin\/directory\/v1\/groups\/([^/]+)\/hasMember\/([^/]+)$/;

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
};

export const createMockGoogleApiHandler = (users: User[], twoFactorAuthGroupId: string) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    request.resume();
    const { pathname } = new URL(request.url ?? "/", "https://localhost");

    if (request.method === "GET" && pathname === "/healthcheck") {
      sendJson(response, 200, { status: "ok" });
      return;
    }

    if (request.method === "POST" && pathname === "/token") {
      sendJson(response, 200, { access_token: "mock-google-access-token", token_type: "Bearer", expires_in: 3600 });
      return;
    }

    const hasMember = request.method === "GET" ? HAS_MEMBER_PATH.exec(pathname) : null;
    if (hasMember) {
      const groupId = decodeURIComponent(hasMember[1]);
      const email = decodeURIComponent(hasMember[2]);
      const isMember = groupId === twoFactorAuthGroupId &&
        users.some((user) => user.email === email && user.multifactor === true);
      console.log(`mock 2FA group check: ${email} in ${groupId}: ${isMember}`);
      sendJson(response, 200, { isMember });
      return;
    }

    // Google API error shape, so clients surface a GoogleJsonResponseException.
    sendJson(response, 404, { error: { code: 404, message: `No mock for ${request.method} ${pathname}` } });
  };

export const startMockGoogleApi = (
  users: User[],
  { twoFactorAuthGroupId, hostnames, caRoot, port }: {
    twoFactorAuthGroupId: string;
    hostnames: string[];
    caRoot: string;
    port: number;
  },
): void => {
  const certFile = "/tmp/mock-google-api.pem";
  const keyFile = "/tmp/mock-google-api-key.pem";
  const configFile = "/tmp/mock-google-api.cnf";
  writeFileSync(configFile, [
    "[req]",
    "distinguished_name = dn",
    "prompt = no",
    "[dn]",
    `CN = ${hostnames[0]}`,
    "[ext]",
    "basicConstraints = critical, CA:FALSE",
    "keyUsage = critical, digitalSignature, keyEncipherment",
    "extendedKeyUsage = serverAuth",
    `subjectAltName = ${hostnames.map((hostname) => `DNS:${hostname}`).join(", ")}`,
    "",
  ].join("\n"));
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "30",
    "-config", configFile, "-extensions", "ext",
    "-CA", `${caRoot}/rootCA.pem`, "-CAkey", `${caRoot}/rootCA-key.pem`,
    "-keyout", keyFile, "-out", certFile,
  ], { stdio: "inherit" });

  createServer(
    { cert: readFileSync(certFile), key: readFileSync(keyFile) },
    createMockGoogleApiHandler(users, twoFactorAuthGroupId),
  ).listen(port, () => {
    console.log(`mock Google API listening on ${port} for ${hostnames.join(", ")}`);
  });
};
