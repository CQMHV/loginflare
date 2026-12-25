# Updating and recovering Loginflare

[简体中文](upgrading.zh-CN.md) · [Installation](deployment.md)

**0.2.0 starts a new installation history.** Use a new Worker name and an unused hostname. No earlier database, bucket, secret or administrator is imported. Leave other services and their backups separate. The procedure below applies to instances created by this installer, including verification of the initial release.

## Review and apply

1. Read the release notes and verify the download as described in [Installation](deployment.md). Save the exact file until verification succeeds. Back up D1 and both R2 buckets together. Protect the private bucket backup as a secret.
2. Open the package and choose **Update**. Enter the Cloudflare account ID, the original Worker name and a temporary token. The installer reads the instance identity, active deployment, storage settings and migration ledger. It obtains the login domain from the installation record.
3. Check the account, hostname, versions, storage and pending migrations. Stop if the plan is unexpected. Confirm to proceed. The installer takes an exclusive D1 lease, checks the target again, applies reviewed changes and publishes the embedded Worker with its assets.
4. Wait for verification and open the returned URL. Check a sign-in and an application callback. Revoke the temporary token. Running the verified package again with unchanged settings only checks the installation.

For a terminal, supply `CLOUDFLARE_API_TOKEN` through the environment. Replace `loginflare` with your executable path or `node loginflare-0.2.0.mjs`. Use the same options for both commands. Each new plan has to be reviewed if the target changes.

```sh
loginflare plan --account ACCOUNT_ID --worker WORKER_NAME
loginflare apply --account ACCOUNT_ID --worker WORKER_NAME --confirm PLAN_PROOF
loginflare verify --account ACCOUNT_ID --worker WORKER_NAME
```

## If an operation stops

- **Initial installation** — use the exact package, account, name, domain and administrator address again. Allow DNS and TLS to finish. Read the new plan before confirming. If installation already finished, use Update to verify it and get the setup link.
- **Update** — rerun the original package with the same options. Do not switch packages during an unfinished release. If a request timed out, inspect the active deployment and the new plan first. An uncertain promotion can leave a lease for up to 15 minutes. Do not remove the lock manually.
- **Conflicting resources or history** — stop. Check the account, Worker tags, active version, domains, bindings, both buckets and database. Restore missing original resources from a consistent backup. Never generate replacement authentication material for an existing database. A split deployment, altered migration, downgrade or different build of the same version cannot be confirmed.
- **Recovery** — installation does not roll back database changes or delete resources. A published Worker may already be serving traffic when verification fails. Resolve the underlying problem and resume verification. For data loss, isolate the deployment, restore a consistent set of resources and verify it before reopening access. Do not point an older Worker at newer data.
