/* eslint-disable no-console */
// Mint a legacy-path user_session JWT for the local e2e harness.
//
// SECURITY (review blocker B1-live-secret, round 1): the signing secret is
// NEVER hardcoded. It is read from the E2E_JWT_SECRET environment variable,
// which .e2e/run-e2e.sh generates as a THROWAWAY random secret and passes to
// both this script and the `next dev` server it starts. Reusing a throwaway
// secret keeps the real NEXTAUTH_SECRET out of the repo and out of git history.
//
// Usage: E2E_JWT_SECRET=<secret> node .e2e/mint-jwt.mjs > .e2e/jwt.txt

import { SignJWT } from 'jose';

const secretValue = process.env.E2E_JWT_SECRET;
if (!secretValue) {
  console.error(
    'ERROR: E2E_JWT_SECRET is not set. Run this script through .e2e/run-e2e.sh, ' +
      'or export E2E_JWT_SECRET=<throwaway-secret> matching the NEXTAUTH_SECRET ' +
      'of the dev server you are testing against. A live secret must never be ' +
      'hardcoded here.',
  );
  process.exit(1);
}

const secret = new TextEncoder().encode(secretValue);

const token = await new SignJWT({
  type: 'user',
  tokenType: 'access',
  userUuid: 'e0000000-0000-0000-0000-000000000001',
  companyUuid: 'c0000000-0000-0000-0000-000000000001',
  email: 'e2e@example.com',
  name: 'E2E Tester',
  oidcSub: 'e2e-sub-1',
})
  .setProtectedHeader({ alg: 'HS256' })
  .setIssuedAt()
  .setExpirationTime('1h')
  .sign(secret);

console.log(token);