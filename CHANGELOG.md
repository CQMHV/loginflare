# Changelog

## 0.2.1

- Ship the smallest Noto Sans SC font subsets as same-origin WOFF2 files. Chinese text on the setup and sign-in pages can use these fonts under the existing Content Security Policy.
- Check every font URL in the packaged stylesheets against the files included in the installer.

For a 0.2.0 instance, choose **Update** and enter the existing Worker name. This patch has no database migrations and keeps the current domain, storage and administrator setup. See the [update guide](https://github.com/CQMHV/loginflare/blob/v0.2.1/docs/upgrading.md).

For a new installation, [verify the download and follow the installation guide](https://github.com/CQMHV/loginflare/blob/v0.2.1/docs/deployment.md).

## 0.2.0

- Install Loginflare on a new Cloudflare hostname from a single download. Choose the Windows, macOS or Linux executable, or the portable Node.js module. Each contains the same Worker, assets, database schema and local installer.
- Review the target and pending changes before writing to Cloudflare. The installer keeps the API token on the operator's machine and sends it only to the Cloudflare API. The deployed application accepts no provisioning credentials.
- Verify the running build, storage, database and login domain after deployment. Open the setup link and confirm the first administrator by email. The administration page links to packages for future releases.
- **Fresh installations only.** This version starts a new database history. Use a new Worker and an unused hostname. There is no import or in-place upgrade from earlier installations. Keep any existing service separate.
- Update authentication and build dependencies. Reduce database round trips in account lists, avoid scanning all sessions during sign-in and improve background cleanup under load.

Read the [installation guide](https://github.com/CQMHV/loginflare/blob/v0.2.0/docs/deployment.md) and [recovery instructions](https://github.com/CQMHV/loginflare/blob/v0.2.0/docs/upgrading.md) before running a package. Verify the file and its GitHub attestation first.
