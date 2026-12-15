// inspired by https://github.com/panva/node-oidc-provider-example/tree/master/03-oidc-views-accounts
import { readFileSync } from "node:fs";
import { createFindAccount, type User } from "./find-account.ts";
import { startMockGoogleApi } from "./mock-google-api.ts";
import { makeProvider } from "./make-provider.ts";

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set`);
  }
  return value;
};

const port = Number(required("OIDC_PORT"));
const issuer = required("OIDC_ISSUER");
const usersFile = required("OIDC_USERS_FILE");
const redirectURIs = required("OIDC_REDIRECT_URIS")
  .split(",")
  .map((uri) => uri.trim())
  .filter(Boolean);

const users: User[] = JSON.parse(readFileSync(usersFile, "utf8"));
const findAccount = createFindAccount(users);
const oidc = makeProvider(
  issuer,
  required("OIDC_CLIENT_ID"),
  required("OIDC_CLIENT_SECRET"),
  redirectURIs,
  findAccount
);

oidc.listen(port, () => {
  console.log(`local oidc provider listening: ${issuer}`);
});

const twoFactorAuthGroupId = process.env.MOCK_TWO_FACTOR_AUTH_GROUP_ID;
if (twoFactorAuthGroupId) {
  startMockGoogleApi(users, {
    twoFactorAuthGroupId,
    hostnames: required("MOCK_GOOGLE_API_HOSTNAMES").split(","),
    caRoot: required("MOCK_GOOGLE_API_CAROOT"),
    port: Number(required("MOCK_GOOGLE_API_PORT")),
  });
}
