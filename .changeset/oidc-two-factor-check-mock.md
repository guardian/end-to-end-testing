---
"@guardian/end-to-end-testing": minor
---

Mock pan-domain-authentication's Google 2FA group check in the OIDC provider image, enabled with `twoFactorAuthGroupId`, `caRootCertFile` and `caRootKeyFile` on `OidcProviderContainer`. Point an application at it with `mockedTwoFactorCheckApi` on `ApplicationContainer`. The OIDC provider now listens on port 8080 instead of 80.
