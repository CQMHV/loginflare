# 安装 Loginflare

[English](deployment.md) · [更新与恢复](upgrading.zh-CN.md) · [运行诊断](operations.zh-CN.md)

在管理 Cloudflare 的电脑上下载**一个安装器**。其中包含 Worker、静态资源、数据库脚本和本机安装界面。使用原生版无需安装 Git、包管理器或 Node.js。服务和数据均在自己的 Cloudflare 账号内。

**全新安装**请使用新的 Worker 名称和空闲的登录域名。安装器不导入其他部署的数据库、密钥或账号。已有 0.2.0 实例请按[更新与恢复](upgrading.zh-CN.md)操作。

## 开始前

- 准备一个已激活的 Cloudflare 站点和一个登录域名，例如 `login.example.com`。该主机名应没有 A、AAAA、CNAME、NS 记录或其他 Worker 绑定。安装器会把它设为 [Worker 自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。
- 在目标账号启用 R2 和 [Email Sending](https://developers.cloudflare.com/email-service/)。面向任意用户邮箱发信需要 Workers Paid。确认安装前请核对套餐限制和费用，准备一个现在就能收信的管理员邮箱。
- 以 `example.com` 为站点时，请预留 `notify.example.com` 用于发信。安装器向 Cloudflare 查询所需的 DNS 记录，检查冲突后补齐缺失项。有冲突会停止，交由管理员处理。发件人为 `noreply@notify.example.com`。
- 从 Cloudflare 控制台复制 32 位十六进制**账号 ID**。Worker 名称使用 2 至 42 位小写字母、数字或连字符，以字母开头，不能以连字符结尾。

## 核验下载文件

在 [GitHub Releases](https://github.com/CQMHV/loginflare/releases) 选择提供下列文件的版本。文件应与操作系统、处理器架构和版本标签一致。未提供对应安装器的版本不能使用此流程。

| 平台 | 以 0.2.1 为例 |
| --- | --- |
| Windows x64 | `loginflare-0.2.1-windows-x64.exe` |
| macOS Apple Silicon | `loginflare-0.2.1-macos-arm64` |
| macOS Intel | `loginflare-0.2.1-macos-x64` |
| Linux x64 | `loginflare-0.2.1-linux-x64` |
| Linux ARM64 | `loginflare-0.2.1-linux-arm64` |
| Node.js 24+ 便携版 | `loginflare-0.2.1.mjs` |

运行前先核对 [GitHub 构建证明](https://cli.github.com/manual/gh_attestation_verify)。将 `FILE` 替换为下载的文件名，将 `COMMIT` 替换为所选发行标签指向的完整提交 ID。构建从 `main` 上的该提交启动。

```sh
gh attestation verify FILE --repo CQMHV/loginflare --signer-workflow CQMHV/loginflare/.github/workflows/release.yml --source-ref refs/heads/main --source-digest COMMIT
```

对照 `SHA256SUMS` 同名行核对文件摘要。Windows 使用 `Get-FileHash -Algorithm SHA256 FILE`，macOS 使用 `shasum -a 256 FILE`，Linux 使用 `sha256sum FILE`。仅核对摘要无法确认发行者。验证失败时请停止。原生版暂未提供 Windows 发布者证书或 Apple 公证。系统拦截原生程序时，可用 Node.js 运行已核验的便携版。

## 创建短期令牌

创建[自定义用户 API 令牌](https://dash.cloudflare.com/profile/api-tokens)，有效期留出验证 DNS 和 TLS 的时间。资源范围仅选目标账号和登录站点。下表采用 [Cloudflare 权限名称](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)。

| 范围 | 首次安装或继续首次安装 | 更新已安装的实例 |
| --- | --- | --- |
| 账号 | Workers Scripts、D1、Workers R2 Storage、Turnstile、Email Sending 均为 **Edit** | Workers Scripts、D1、Workers R2 Storage 均为 **Edit** |
| 站点 | Zone **Read**、DNS **Edit** | 无需变更 DNS |

安装器从本机向 Cloudflare API 发送凭据。部署后的服务使用自己的存储和发信绑定。不要把令牌填入 Worker、仓库、工单、网址或命令参数。严格限制对令牌及私有桶的访问。

## 安装

1. Windows 直接打开可执行文件。macOS 或 Linux 在下载目录执行 `chmod +x FILE` 和 `./FILE`。便携版执行 `node loginflare-0.2.1.mjs`。
2. 安装器在 `http://127.0.0.1` 的随机端口打开本机会话。保持程序运行。也可加 `--no-open` 打印链接，再用同一台电脑的浏览器打开。链接包含会话凭据，请勿分享或转发端口。会话结束后可重新启动安装器。
3. 选择“全新安装”，填写账号 ID、Worker 名称、登录域名（不含协议和路径）、管理员邮箱和临时令牌。点击“检查安装计划”。这一步只读核对登录主机名并[预览发信 DNS](https://developers.cloudflare.com/api/email-sending/subdomains/methods/preview/)。有冲突时请先解决，再检查计划。
4. 核对账号、域名、管理员邮箱、发信域名、待补充的 DNS 记录、版本和待执行的 SQL 文件。点击“安装 Loginflare”后才开始写入 Cloudflare。安装器创建 Worker、一个 D1 数据库、独立的密钥桶和媒体桶、Turnstile 组件，配置发信域名、DNS 记录、登录域名及定时维护。安装期间会记录资源归属和进度，便于中断后继续。两个桶默认都不公开。
5. 等待部署核验完成，点击“创建管理员”，在登录域名请求邀请。邮件只会发往之前指定的管理员邮箱。请在 20 分钟内打开一次性链接，设置用户名和密码。已有链接有效时，再次请求不会使原链接失效。若投递失败，请至少等待一分钟或按限流提示重试。管理员邮箱与实例绑定，单独修改数据库中的地址无法转发邀请。
6. 结束本机会话并撤销临时令牌。登录后检查 `https://login.example.com/api/readiness` 是否返回 `{"status":"ready"}`。妥善记录账号 ID、Worker 名称、域名并保留已核验的安装器。安排[备份](operations.zh-CN.md)，再[接入第一个应用](oauth.zh-CN.md)。

核验停滞时，检查 DNS、TLS 和所提示的步骤。使用原安装器与相同信息[继续安装](upgrading.zh-CN.md#中断后如何处理)。安装器不会自动删除部分创建的资源。尚未完成的操作请用原安装器继续。

## 终端用法

用可执行文件路径或 `node loginflare-0.2.1.mjs` 替换 `loginflare`。`info` 和 `licenses` 可离线运行。请通过凭据管理器向命令环境提供 `CLOUDFLARE_API_TOKEN`，完成后移除。检查计划后，把返回的 `proof` 填入 `PLAN_PROOF`，其他选项保持一致。目标或发行包变化后请重新核对。

```sh
loginflare info
loginflare plan --account ACCOUNT_ID --worker my-login --domain login.example.com --email admin@example.com
loginflare apply --account ACCOUNT_ID --worker my-login --domain login.example.com --email admin@example.com --confirm PLAN_PROOF
loginflare verify --account ACCOUNT_ID --worker my-login
```

最后一条命令检查活动部署、数据库、私有材料、媒体配置、定时任务和服务状态。管理员认领前检查初始化页面并返回安装地址。认领后要求应用就绪。后续可选配[公开图片交付](public-media.zh-CN.md)。
