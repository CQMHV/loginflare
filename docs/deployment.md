# Install Loginflare

[简体中文](deployment.zh-CN.md) · [Updates and recovery](upgrading.md) · [Operations](operations.md)

Use **one installer** on the computer from which you manage Cloudflare. It contains the Worker, static files, database schema and a local setup screen. Native packages run without a checkout, package manager or installed Node.js. Hosting remains in your Cloudflare account.

**For a new installation**, choose a new Worker name and an unused login hostname. The installer cannot import another deployment’s database, keys or accounts. To upgrade an instance created with 0.2.0, follow [Updates and recovery](upgrading.md).

## Before starting

- Choose an active Cloudflare zone and a hostname such as `login.example.com`. Leave that hostname free of A, AAAA, CNAME and NS records and other Workers. The installer will attach it as a [Worker Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).
- Enable R2 and [Email Sending](https://developers.cloudflare.com/email-service/) on the selected account. Use Workers Paid for delivery to arbitrary user addresses. Check current plan limits and charges before applying the plan. Use an administrator mailbox you can open now.
- Reserve `notify.example.com` for sending when your zone is `example.com`. The installer requests the required DNS records from Cloudflare, checks for conflicts and creates missing records. A conflict requires operator review. The sender is `noreply@notify.example.com`.
- Note the **account ID** from the Cloudflare dashboard. It has 32 hexadecimal characters. Use a Worker name of 2–42 lowercase letters, digits or internal hyphens, starting with a letter.

## Verify the download

Choose a [GitHub Release](https://github.com/CQMHV/loginflare/releases) with these assets. Match the file to your platform and the selected release tag. If the release has no matching installer, it cannot be used for this procedure.

| Platform | Example download for 0.2.1 |
| --- | --- |
| Windows x64 | `loginflare-0.2.1-windows-x64.exe` |
| macOS Apple Silicon | `loginflare-0.2.1-macos-arm64` |
| macOS Intel | `loginflare-0.2.1-macos-x64` |
| Linux x64 | `loginflare-0.2.1-linux-x64` |
| Linux ARM64 | `loginflare-0.2.1-linux-arm64` |
| Node.js 24+ | `loginflare-0.2.1.mjs` |

Before running the file, verify its [GitHub build attestation](https://cli.github.com/manual/gh_attestation_verify). Replace `FILE` with the downloaded filename and `COMMIT` with the full commit ID of the selected release tag. The build runs on `main` at that commit.

```sh
gh attestation verify FILE --repo CQMHV/loginflare --signer-workflow CQMHV/loginflare/.github/workflows/release.yml --source-ref refs/heads/main --source-digest COMMIT
```

Compare the file's SHA-256 with its own line in `SHA256SUMS`. On Windows use `Get-FileHash -Algorithm SHA256 FILE`, on macOS `shasum -a 256 FILE`, and on Linux `sha256sum FILE`. Checksums alone do not authenticate the publisher. If verification fails, stop. These packages have no Windows publisher certificate or Apple notarization. If the operating system blocks an executable, use the verified portable module with Node.js.

## Create a short-lived token

Create a [custom user API token](https://dash.cloudflare.com/profile/api-tokens) with time for DNS and TLS verification. Restrict resources to the selected account and login zone. Use the [Cloudflare permission names](https://developers.cloudflare.com/fundamentals/api/reference/permissions/) below.

| Scope | Install or resume initial setup | Update an installed instance |
| --- | --- | --- |
| Account | Workers Scripts, D1, Workers R2 Storage, Turnstile and Email Sending **Edit** | Workers Scripts, D1 and Workers R2 Storage **Edit** |
| Zone | Zone **Read**, DNS **Edit** | No DNS changes |

The installer sends this credential to the Cloudflare API from your computer. The service receives its own storage and mail bindings. Never add the API token to a Worker, repository, issue, URL or command argument. Treat the token and access to the private bucket as sensitive.

## Install

1. On Windows, open the executable. On macOS or Linux, run `chmod +x FILE` and `./FILE` in the download directory. For the portable module, run `node loginflare-0.2.1.mjs`.
2. The installer opens a private `http://127.0.0.1` session on a random port. Keep the process running. Use `--no-open` to print a link and open it on the same computer. The link includes a session secret. Do not share it or forward the port. Relaunch if the session ends.
3. Select **New installation**. Enter the account ID, Worker name, login hostname (no scheme or path), administrator email and temporary token. Choose **Review plan**. This step checks the hostname and [previews the sending DNS records](https://developers.cloudflare.com/api/email-sending/subdomains/methods/preview/) without writing anything. Resolve conflicts before continuing.
4. Check the account, domain, administrator mailbox, sending domain, missing DNS records, version and pending SQL files. Confirm **Install Loginflare** to create resources. This is the first step that writes to Cloudflare. It creates a Worker, one D1 database, separate private and media R2 buckets, a Turnstile widget, the sending domain, DNS records, the login domain and a maintenance schedule. Resource names and progress are recorded so an interrupted installation can resume. Neither bucket has public access by default.
5. Wait for the deployment check. Open **Create administrator** and request the invitation on the login domain. Only the chosen mailbox receives it. Open the single-use link within 20 minutes to choose a username and password. A new request while the link is valid preserves the original link. If delivery fails, wait at least one minute or follow the retry notice before requesting another link. The mailbox is bound to the installation. Editing the database cannot redirect an invitation.
6. End the local session and revoke the temporary token. Sign in and check that `https://login.example.com/api/readiness` returns `{"status":"ready"}`. Keep a secure record of the account ID, Worker name, hostname and verified package. Set up [backups](operations.md) and [connect your first application](oauth.md#connect-your-first-application).

If verification stalls, check DNS, TLS and the reported step. Use the same package and original fields to [resume](upgrading.md#if-an-operation-stops). The installer does not delete partial resources. A new package cannot complete an interrupted operation.

## Terminal use

Replace `loginflare` with the executable path or `node loginflare-0.2.1.mjs`. The `info` and `licenses` commands run offline. Provide `CLOUDFLARE_API_TOKEN` from a secret manager in the command environment, then remove it when done. Use the proof from the reviewed plan and identical options on apply. The proof expires when the target or package changes.

```sh
loginflare info
loginflare plan --account ACCOUNT_ID --worker my-login --domain login.example.com --email admin@example.com
loginflare apply --account ACCOUNT_ID --worker my-login --domain login.example.com --email admin@example.com --confirm PLAN_PROOF
loginflare verify --account ACCOUNT_ID --worker my-login
```

The final command checks the active deployment, database, private material, media, schedule and service. Before the administrator claims the invitation, it checks setup availability and returns the setup URL. After the claim, it requires application readiness. To change media delivery later, follow [Public image delivery](public-media.md).
