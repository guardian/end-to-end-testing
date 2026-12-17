import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createMockGoogleApiHandler } from "./mock-google-api.ts";

const groupId = "2fa@example.com";
let server: Server;
let baseUrl: string;

before(async () => {
  server = createServer(createMockGoogleApiHandler([
    { email: "with-2fa@example.com", firstName: "A", lastName: "B", multifactor: true },
    { email: "without-2fa@example.com", firstName: "C", lastName: "D" },
  ], groupId));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

const hasMember = async (group: string, email: string) => {
  const response = await fetch(
    `${baseUrl}/admin/directory/v1/groups/${encodeURIComponent(group)}/hasMember/${encodeURIComponent(email)}`,
  );
  assert.equal(response.status, 200);
  return (await response.json()).isMember;
};

test("issues an access token", async () => {
  const response = await fetch(`${baseUrl}/token`, { method: "POST", body: "grant_type=x" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { access_token: "mock-google-access-token", token_type: "Bearer", expires_in: 3600 });
});

test("reports 2FA group membership only for multifactor users in the configured group", async () => {
  assert.equal(await hasMember(groupId, "with-2fa@example.com"), true);
  assert.equal(await hasMember(groupId, "without-2fa@example.com"), false);
  assert.equal(await hasMember(groupId, "unknown@example.com"), false);
  assert.equal(await hasMember("other@example.com", "with-2fa@example.com"), false);
});

test("answers the health check and rejects unknown routes", async () => {
  assert.equal((await fetch(`${baseUrl}/healthcheck`)).status, 200);
  const response = await fetch(`${baseUrl}/admin/directory/v1/groups`);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, 404);
});
