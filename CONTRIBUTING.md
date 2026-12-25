# Contributing

Describe the problem and intended behavior in an existing issue, or open one when none covers it. Keep unrelated changes separate. Report vulnerabilities through [the security policy](SECURITY.md).

Use Node.js 24 and the pnpm version in `package.json` for application development. Follow the README's local setup, then run `pnpm check` and the affected browser flows with `pnpm test:e2e`. Tests use isolated local data and simulated mail. Do not use production accounts, resources or credentials for tests.

Preserve the existing OIDC, account-security and administrator boundaries. Add regression coverage for changed behavior, including concurrency when changing grants, credentials or authority. Update both language variants of affected public documentation and UI text.

## Database changes

Append ordered SQL files under `migrations/`. Record the name, digest and release mode in `release.json`. Never edit published files. The initial schema runs only when bootstrapping a database. Changes for running instances need mode `online`, an independently reviewed digest and representative-data tests that cover the Worker currently serving traffic. Plan a separate maintenance procedure for incompatible changes. Keep the [recovery guide](docs/upgrading.md) current.

## Build and test a release

1. Align `package.json` and `release.json`. Document the target version in both upgrade guides and under an exact version heading in `CHANGELOG.md`. Review the generated notices and checksums.
2. Run `pnpm check`, `pnpm test:e2e` and `pnpm release:check`. Then run `pnpm release:pack` followed by `pnpm test:distribution`. The latter runs the portable installer without the checkout and exercises the production modules on local D1 and R2. It intercepts external provisioning and email.
3. Find the portable module, provenance and notes under `work/installers/<version>/`. Local edits are labeled `local`. Run `node scripts/build-native.mjs` under Node.js **26.15.1** on a supported target to embed that module in an executable. This build uses Node's [single executable support](https://nodejs.org/api/single-executable-applications.html). It checks the runtime license and smoke-tests the resulting executable. Keep the builder version, license hash and workflow aligned.
4. For an approved release, use an existing `v<version>` tag pointing at the exact clean `main` commit. Dispatch **Prepare installer release** from that commit with the same tag. CI builds and tests one portable payload. Native runners consume that artifact, check its provenance and exercise each executable. The final job produces SHA-256 checksums, GitHub attestations and a draft release. It does not deploy a Worker.
5. Inspect the draft notes, provenance, downloads and [attestations](docs/deployment.md#verify-the-download). Check all five native packages and the portable module against the tag, including the package digest printed by `info`. Native builds have no publisher certificate or Apple notarization. Publishing the reviewed draft is a separate action.

Local database state, credentials, logs and the runtime test fixtures stay outside the package. The application repository does not need a Cloudflare token for builds or CI.
