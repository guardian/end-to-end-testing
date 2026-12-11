import { Provider, type FindAccount } from "oidc-provider";

export const makeProvider = (
  issuer: string,
  oidcClientId: string,
  oidcClientSecret: string,
  redirectURIs: string[],
  findAccount: FindAccount
) => {
  const provider = new Provider(issuer, {
    clients: [
      {
        client_id: oidcClientId,
        client_secret: oidcClientSecret,
        redirect_uris: redirectURIs,
      },
    ],
    claims: {
      openid: [
        "sub",
        "email",
        "email_verified",
        "given_name",
        "family_name",
        "name",
      ],
    },
    pkce: {
      required: () => false,
    },
    findAccount,
  });
  // Trust X-Forwarded-* from a reverse proxy such as Chekov.
  provider.proxy = true;
  return provider;
};
