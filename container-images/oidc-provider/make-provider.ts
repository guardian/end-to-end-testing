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
  // The dev sign-in form builds its action URL from the request protocol; force https.
  provider.middleware.unshift(async (ctx, next) => {
    if (ctx.path.startsWith("/interaction/")) {
      ctx.request.header["x-forwarded-proto"] = "https";
    }
    await next();
  });
  return provider;
};
