# PR portal tracker: design

Date: 2026-12-13. Size: small change (one new module, one new deployment).

## Intent

Herman has an application in the IRCC Permanent Residence Portal
(`prson-srpel.apps.cic.gc.ca`). He wants an email as soon as anything moves
(an officer is assigned, the photo or address is reviewed, the status or phase
changes) instead of opening the portal by hand.

## Goals

- Sign in to the PR portal on a schedule and read every case of the account
  plus each case's documents.
- Store each check in PostgreSQL and email a readable list of what changed.
- Run on `dell-home` (Coolify, residential IP) as its own service.

## Non-goals

- No changes to the GCKey tracker or its production deployment on `elitebook-home`.
- No writes to the portal: GET requests only after sign-in.
- One portal account, configured through environment variables. No tenant API.

## Anti-goals

- The portal password in the repository, in logs, or in an email.
- A browser. The portal does not need one.

## Constraints (found on 2026-12-13)

- Sign-in is AWS Cognito, `USER_SRP_AUTH`, user pool `ca-central-1_1PhZGOrfX`,
  web client `4v47uajskmhp37d86l5fq3lt54`, region `ca-central-1`. The page
  lower-cases the email and sends `ClientMetadata: { group: "Clients" }`.
- The API is `https://api.prson-srpel.apps.cic.gc.ca`, authorised with
  `Authorization: Bearer <Cognito ID token>`.
- Known endpoints: `GET /v2/cases`, `GET /v2/cases/{id}/documents/`.
- Known case fields: `officeId`, `members`, `status`, `phase`,
  `addressApproved`, `submittedAt`. Known document fields: `caseMemberId`,
  `documentApproved`, `isComplete`, rejection reasons.
- Open: whether sign-in asks for a second factor. The supplied password was
  rejected twice, so this could not be seen yet. If Cognito returns any
  challenge after the password, the check fails with the challenge name.
- `amazon-cognito-identity-js` jumped from 6.3.19 to a rewritten 10.0.0 on
  2026-12-10. It is not used.

## Approaches

1. **New module in this repository, plain HTTP (chosen).** Reuses the
   notifier, database, API-key guard and config. SRP is about 60 lines on
   `node:crypto`, checked offline against `amazon-cognito-identity-js@6.3.12`.
2. Browser automation like the GCKey tracker. Heavy, and nothing here needs it.
3. A separate repository. Rewrites email, scheduling and persistence.

## Design

- `src/pr-portal/`:
  - `cognito-srp.ts`: pure SRP maths and the two Cognito calls. Returns the ID token.
  - `pr-portal.client.ts`: sign in, `GET /v2/cases`, then documents per case.
    Returns `{ cases, documents }` where `documents` is keyed by case id.
  - `lib/diff.ts`: generic deep diff of two snapshots into readable lines.
    Array items that carry an `id` are matched by id. Friendly wording for the
    known fields (officer assigned, status, phase, office, address, document
    review); every other difference is reported by its path, so an unknown
    field still produces an email.
  - `pr-portal-check.entity.ts`: table `pr_portal_checks` (trigger, status,
    error, timestamps, content hash, changed, changes, snapshot).
  - `pr-portal.service.ts`: one check at a time; baseline, change and failure
    emails with the same rules as the GCKey tracker.
  - `pr-portal.scheduler.ts`: its own cron.
  - `pr-portal.controller.ts`: `GET /pr-portal/status`, `GET /pr-portal/checks`,
    `POST /pr-portal/check`, behind the existing API key.
- Environment: `PR_PORTAL_EMAIL`, `PR_PORTAL_PASSWORD`, `PR_PORTAL_NOTIFY_TO`
  (falls back to `NOTIFY_EMAIL_TO`), `PR_PORTAL_CRON` (default `7 * * * *`).
  The module is idle when `PR_PORTAL_EMAIL` is empty, so existing deployments
  do not change. The GCKey tracker is already idle when it has no tenants.
- No "no update" email for the PR portal: hourly checks would send 24 a day.
- Deployment: new Coolify service on `dell-home`, the existing image, its own
  PostgreSQL, PR portal variables only. Sender address on `hermanliang.dev`.

## Left to the builder

Exact field names of the API responses beyond the ones listed; the diff is
generic so they do not need to be known up front.

## Changes after review (2026-12-13)

- The diff reports each differing top-level field of a case or document once
  (not per nested path); list order is ignored. Status and phase use the
  portal's English label (`statusEn`, `phaseEn`).
- `pr_portal_checks.notified_at`: a check only becomes the baseline for later
  comparisons once its email was delivered (or it had nothing to send), so a
  change whose email failed is reported again on the next check.
- Email subjects are one line of at most 160 characters.
