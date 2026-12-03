# Project rules — Farmer App

These are standing instructions for every turn in this repository. They override
what is convenient: if a request can be done faster against staging, it is still
done on dev first.

## 1. Every change starts on dev — no exceptions

There are three environments and they are one-way:

```
dev (this machine, Docker)  ──▶  staging (zmyvkwijloqylvftvhvq)  ──▶  production (swmbmtvwgksicfnfsehg)
branch `development`             branch `staging`                      branch `main`
```

**Before touching any file, the dev environment is open and on screen.** Concretely,
at the start of a code turn:

1. Local stack up — `npm run stack:start` (API on `127.0.0.1:54421`, Studio on
   `54423`); `curl http://127.0.0.1:54421/auth/v1/health` answers `200`.
2. Dev server up — `npm run dev` with `VITE_APP_ENV=dev` in `.env.local`, shown in
   the preview panel (loopback URL + PID).
3. Only then edit. The change is developed, type checked and tested against the
   local stack.

If the preview is not dev when a change is requested — a staging bundle, a
deployed site, a `.env.local` pointing somewhere else — **switch to dev first and
say so**. Never start editing while the only running copy is staging or production.

## 2. Never develop against staging or production

Writing code itself is harmless; pointing it at a shared database is not. While a
change is in progress, do not:

- point `.env.local` at staging or production, or run `vite` / `vite build` with
  `VITE_APP_ENV=staging|production` to try work in progress;
- run SQL, `supabase db push`, `supabase/apply-all.sql`, or any insert/update/delete
  against `zmyvkwijloqylvftvhvq` or `swmbmtvwgksicfnfsehg`;
- edit rows, users, documents or buckets in those projects;
- deploy a site, publish an OTA channel, or push to `staging` / `main`;
- "quickly fix it on staging" because dev is slow to start. Start dev instead.

**Reads are fine, writes are not.** Read-only inspection (`verify:environments`,
a catalog query, checking whether an RPC exists) is allowed on any environment;
anything that changes state in a shared project needs the approval in §4.

## 3. Fixes are made once, on dev

A bug found on staging or production is reproduced and fixed on `development`,
then promoted again through the normal path. A patch written straight into
`staging` or `main` is how the three environments stop being one product.

## 4. Promotion is one approved step at a time

The user's approval of one environment is never approval of the next.

| The user says | What is done |
|---|---|
| "make this change" | work on `development` only; show it in the dev preview |
| "deploy to staging" / "push to staging" | merge `development` → `staging`, push, `npm run verify:environments -- --staging`, report — and **stop** |
| "deploy to production" / "push to production" | merge `staging` → `main`, push, `npm run verify:environments -- --production`, report |

- **Never merge two steps in one go**, even when the change is trivial or the user
  seems in a hurry. "Looks good on dev" is not staging approval; "staging is fine"
  is not production approval.
- **Never skip a stage.** A one-line fix, a copy change, a hotfix: all go
  `development` → `staging` → `main`.
- Each merge is what republishes that environment's OTA bundle, so a merge is a
  release. Report the commit SHA and the channel it published to.
- The details of promotion, gates and what each check proves live in
  `docs/ENVIRONMENTS.md` — read it before promoting.

## 5. Before creating any environment state, check what exists

Never create a project, bucket, secret, cron job or site that already exists, and
never "start over" by deleting one. Inspect first, then act, then report. Deleting
or unpublishing anything that holds real data needs explicit approval.

## 6. Verifiers and cleanup never delete real data

A check creates rows it owns and removes only those, by id, in the same run. It
must never call a hard `DELETE` on a row it did not create: on 2026-11 a cleanup
step in an early verifier removed one production `client_documents` row that was
not its own. That is the failure this rule exists to prevent.

## 7. Preview tells the truth about its environment

When asked which environment is open, answer from evidence, not memory: the
preview tab's URL, the Supabase host in the page's network requests, and the
listening port. `dev` means the page calls `127.0.0.1:54421`; staging and
production mean requests go to `*.supabase.co` under the project ref above.

## Quick reference

| | `dev` | `staging` | `production` |
|---|---|---|---|
| Branch | `development` | `staging` | `main` |
| Database | Docker on this machine, `127.0.0.1:54421` | `zmyvkwijloqylvftvhvq` | `swmbmtvwgksicfnfsehg` |
| Backend comes from | `.env.local` (`VITE_APP_ENV=dev`) | `src/services/appEnvironments.ts` | `src/services/appEnvironments.ts` |
| Sign-in | `923001234567` / `123456`, `923001111111` / `111111` | same | `923001234567` only |
| Site | `farmer-app-dev-97xtwn.freebuff.site` | `farmer-app-staging-i1iih6.freebuff.site` | `farmer-app-production-8sc6a2.freebuff.site` |
| OTA channel | `ota-dev` | `ota-staging` | `ota-production` |
| APK id | `pk.agrishop.farmer.dev` | `pk.agrishop.farmer.staging` | `pk.agrishop.farmer` |
| Local check | `npm run check:fast` | `verify:environments -- --staging` | `verify:environments -- --production` |

## 8. The farmer app's repository is `abakhsh56/Farmer-App`

Every push, workflow, OTA channel and release link points at
**`https://github.com/abakhsh56/Farmer-App`** — the owner's account, whose Actions
run the release workflows and whose Releases the installed APKs poll.
`development`, `staging` and `main` all live there, and `ota-dev`, `ota-staging`
and `ota-production` are all published there.

**`abakhsh565/Farmer-App` receives every push as well.** This checkout
authenticates as that account and it is a collaborator on the first, so the two
copies stay identical; a push that reaches only one of them is a mistake.

`release/environments.json` (`ota.repo` per environment) is the single record of
the channel repository. `scripts/build-apk.mjs`, `scripts/ota-publish.mjs` and
`scripts/verify-release.mjs` all read it — change it there, never per workflow and
never for one environment only.
