# Scaling and local validation

[English README](../README.md) · [中文 README](../README.zh-CN.md) · [Architecture](architecture.md) · [Operations](deployment.md)

Loginflare is a complete account and identity platform for independent deployments, from small teams to large public-facing services. Operators supply their own Cloudflare resources and validate their own workload.

The implementation uses one Worker and one D1 database per environment. D1 is the only supported database backend. Hyperdrive, PostgreSQL, external SQL databases, sharding, and read replicas are not implemented deployment options.

## Capacity dimensions

A million registered accounts is a data-volume scenario. It does not mean a million concurrent sessions, simultaneous logins, or requests per second. Account records, active sessions, OAuth grants, email challenges, and rate-limit keys grow at different rates. The relevant limits depend on database size, write contention, traffic distribution, cryptographic work, email delivery volume, and the selected Cloudflare plan.

Local validation establishes correctness and query behavior in the local runtime. It cannot establish production D1 throughput, global latency, a Cloudflare service guarantee, or a safe public traffic ceiling. No production load-test result is claimed here. Plan remote capacity checks separately against a reviewed test environment and budget.

## Bounded list APIs

Account and management reads use these same-origin JSON endpoints:

| Endpoint | Authorization | Exact lookup fields | Additional response fields |
| --- | --- | --- | --- |
| `GET /api/admin/users` | Verified, active administrator | `id`, `username`, `email` | None |
| `GET /api/admin/applications` | Verified, active administrator | `clientId`, `name` | `issuer` |
| `GET /api/account/sessions` | Verified, active owner with a fresh session | None | `hasOtherSessions` |
| `GET /api/account/applications` | Verified, active owner | None | None |

The parameters are `limit`, `cursor`, and, for a lookup, the pair `lookupField` / `lookupValue`. The default limit is 20; accepted limits are integers from 1 to 100. User email and username lookups are normalized to lowercase. Application names match the complete stored name. Unknown parameters, duplicate parameters, unsupported fields, arbitrary sorts, offsets, and substring filters are rejected.

```text
GET /api/admin/users?limit=20
GET /api/admin/users?limit=20&lookupField=username&lookupValue=example_user
GET /api/admin/applications?limit=20&lookupField=name&lookupValue=Example%20Web
GET /api/account/sessions?limit=20
GET /api/account/applications?limit=20
```

Each list returns this shape, with endpoint-specific item fields:

```json
{
    "items": [],
    "pageInfo": {
        "nextCursor": null,
        "previousCursor": null
    }
}
```

Application management list items contain `clientId`, `name`, `type`, `disabled`, `createdAt` and ownership/status flags; administrator responses also include developer summaries. The account's authorized-application list contains only `clientId`, `name`, `scopes`, `authorizedAt` and `disabled`, read from an indexed per-user consent projection maintained by database triggers. Configuration details and client-secret creation/rotation remain separate operations. User lists project the fields needed for the management table. Session items retain the owner's native session token for native revocation; responses are private and must not be logged or cached.

The native `/api/auth/admin/list-users` and `/api/auth/list-sessions` endpoints are closed. There is no legacy alias or total-count response. Native `/api/auth/revoke-session` and `/api/auth/revoke-other-sessions` remain the session mutation operations.

Lists seek through descending `(createdAt, id)` indexes, or `(createdAt, clientId)` for applications, and read at most `limit + 1` result rows to determine the next boundary. Cursors are opaque HMAC-signed positions bound to the entity, owner, and exact lookup. Reuse the returned cursor with the same lookup; do not construct, edit, or transfer it between endpoints or users. Malformed or mismatched cursors return `INVALID_CURSOR`.

Paginated browser routes use Better Auth's [native SQLite join](https://better-auth.com/docs/adapters/sqlite) to read the session and its user together. Resolving the browser cookie reads only session bindings. Internal session reads reuse the stateless OAuth provider definition to avoid rebuilding its endpoints. The Worker creates a fresh authentication context for each request, checks the current user and keeps the native session deletion and OAuth hooks active. Each page uses a single request-local key for cursor verification and signing. Pages without incoming or outgoing cursors skip the key import.

The paginated account and administrator views offer Previous, Next, and Return to latest and report only the current page's size. They preserve the cursor and applicable search in the URL across reloads and detail navigation. Submitting a changed lookup starts at the latest matching records. The developer workspace uses a bounded request to show all owned applications within the personal limit of 20 as cards, without search or pagination controls. Lists are live reads, not database snapshots: concurrent edits and deletions can change visible records. Return to latest restarts from the current newest boundary.

`hasOtherSessions` covers all of the owner's active sessions. The server checks the page and its lookahead row first. If a cursor could hide every other session, a separate existence query resolves the flag. The current-session badge compares stable session IDs.

## Indexed protocol lookups

OAuth protocol processing remains owned by the pinned Better Auth provider. Loginflare stores parsed callback Origins in `oauthClient.metadata.loginflareRedirectOrigins` and maintains an indexed `oauthClientUri` projection for exact Origin and post-logout destination checks. Migration preparation uses the URL parser; client creation and updates synchronize the projection through database triggers. Native callback strings remain authoritative. Protocol checks no longer enumerate every application to find an allowed destination.

The application list uses a bounded projection rather than loading every client configuration. Client mutation, detail lookup, authorization-code consumption, refresh rotation, consent, token signing, and secret hashing continue to use native provider behavior.

## Atomic limits and maintenance

Authentication and list request boundaries consume persistent rate limits using a conditional D1 UPSERT. Checking and incrementing the allowance is one atomic database operation. A denied request neither increments the count nor extends the window. Storage failure fails closed; Turnstile and the endpoint-specific authentication rules remain enforced.

A Cron Trigger invokes expiry maintenance every five minutes on the same Worker, sharing D1 and the private avatar bucket. It needs no Queue, Durable Object, KV namespace or external maintenance service. Each run is limited by batch count and elapsed time and uses expiry indexes with a safety buffer. It processes rate counters, email challenges, native verification records, obsolete avatars, expired sessions/tokens, and eligible OAuth grant policy. Avatar collection checks the native image reference, deletes obsolete R2 objects before their lifecycle rows, and leaves metadata for retry if R2 fails.

Reference checks prevent collection from deleting a refresh token with retained access-token records or a session still referenced by credentials. Grant-policy collection waits until credentials and relevant session lifetime no longer require the policy. This preserves revocation and offline-refresh semantics. Authentication checks validity on use. Cleanup runs outside the request path and resumes after a partial run. Foreground requests and maintenance share D1, so measure request latency during backlog recovery as well as during idle periods.

Maintenance emits counts, deferred records, and budget state without credentials. Persistent backlog, repeated failures, or exhausted budgets require operational review; they are not reasons to delete live token or grant-policy rows manually.

Each invocation checks the 16 expiry queues and their stored positions in one statement using indexed existence checks. A queue with work gets one page per round. Drained queues wait until the next invocation. For database-only expiry pages, a [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/) advances the cursor and deletes unreferenced rows in one transaction. Both statements seek from the same starting key. The first inspects the last candidate and one lookahead. Its offset is one less than the current page size, so it skips at most 2,499 entries for rate-limit keys and 999 for other queues, regardless of backlog depth. The second selects a bounded set of row IDs inside SQLite before testing references. This trades a second short index walk for fewer D1 calls and avoids transferring a page of IDs to the Worker and back.

Media still needs a separate read for R2 deletion. Grant policy uses its own removal and deferral checks. Empty grant checks consume no write batch. When a queue has another page and budget remains, the Worker [yields for 1 ms](https://developers.cloudflare.com/workers/runtime-apis/scheduler/) to give foreground requests a turn. Time spent waiting counts toward the same deadline.

The budget is 20 batches or 20 seconds per invocation, with up to four batches reserved for pending account deletions when needed. The five-minute expiry buffer still applies. Each run starts with a limit of 2,500 expired rate-limit keys per page. If account deletion and queue checks together take at least 30 ms, the first page is limited to 1,000. If any existing pause between pages takes at least 30 ms to resume, subsequent rate-limit pages also use the smaller limit. The limit can only decrease within a run. Each new run measures these delays again. They are rough signals of contention. Session and OAuth token pages process up to 1,000 candidates each. Other expiry pages, including R2 cleanup and grant policy, process at most 500. References can keep candidates alive, so these limits describe work attempted. Migration `0028_security_proof_session.sql` indexes the cascading session reference on `securityProof`.

After credential maintenance and webhook delivery, [webhook history cleanup](webhooks.md) runs separately. Account changes create business events even when there are no subscriptions. The collector checks up to 40 pages of 500 expired events within a five-second budget. Small transactions limit contention with foreground reads. While more work remains, the collector yields after the first page and every other page thereafter. It also yields after any page where references prevented all deletions. Every event still referenced by a delivery is preserved. The time limits are checked before starting more work. An in-flight transaction can finish after its deadline.

The Cron handler does not delete `userEmail` addresses. An unverified secondary address reserved for more than 24 hours remains subject to the existing targeted, lazy reclaim when that same address is added again. Verified addresses, primary addresses, and account records are outside expiry collection.

## Schema and recovery gate

Native Better Auth `DATE` columns use ISO UTC text. Custom email-challenge timestamps and rate-limit counters use explicit integer milliseconds. Request queries do not alternate between date encodings.

Run a read-only local check for pending migrations and foreign-key violations:

```powershell
pnpm db:check
```

Remote releases check the database’s migration history before publishing. Only tested online migrations run automatically on existing instances; incompatible changes need their own operations procedure. See [deployment](deployment.md).

Stop the development server and any scheduled writers before running `pnpm db:backup`, optionally followed by an output directory. By default a fresh timestamped backup is written under `work/backups/`. A missing optional store is allowed. If an enumerated file disappears, the command fails. Discard the incomplete output and retry in a fresh directory after stopping all writers. The manifest includes local D1 snapshots, local R2 objects (both media and private keys), existing `.dev.vars`, managed local credentials, and SHA-256 checksums. Verify a newly created snapshot with `node scripts/verify-snapshot.mjs <snapshot-directory>` before copying it into an isolated restore directory. Verification checks paths, checksums, SQLite integrity and foreign keys; it does not prove cross-storage consistency if writers were active. Earlier snapshots without checksums must be checked using their original recovery procedure. Treat the entire backup as private authentication material. Recover the matching database, origin, and authentication secret together; encrypted signing keys depend on that secret.

Stop development before restoring `d1/` files to `.cloudflare/state/v3/d1` and restoring other manifest files to their original paths. Run restore verification in an isolated directory. A local backup is not a remote D1 recovery point. For a remote update, use the reviewed environment's D1 recovery facilities and verify its target before restoring.

## Local scale harness

```powershell
pnpm build
pnpm test:scale
pnpm test:scale --sizes=10,10000 --duration=30
```

The default registered-user dataset sizes are 10, 100,000, and 1,000,000. Workload windows default to 30 seconds and exercise concurrency levels of 1, 10, and 50. `--sizes` selects a smaller set for iteration; `--duration` controls the window length in seconds. Generated state and reports live in a fresh `work/scale/<run-id>` directory, separate from the normal development database. The harness does not reuse staging data, create Cloudflare resources, send real mail, or deploy anything. These account/API workloads do not model avatar downloads, image decoding or R2 traffic. Validate image traffic and caching separately for the intended deployment; avatar feature tests cover format validation, ownership, concurrent replacements and bounded collection.

For stages longer than 30 seconds, `report.json` also records the start time and consecutive 30-second windows in `sizes[].stages[]`. Each window lists request counts, errors and p50, p95 and p99 latency for both the full mix and deep user pages. Requests count toward the window in which they started, even when they finish later. Check the length of the last window and sample counts before comparing tails. Use `--duration=300` for five minutes at each concurrency level.

Regular CI runs `pnpm test:scale --sizes=10,10000 --duration=3` after the platform build. These smaller datasets exercise the same mixed operations, concurrency levels, maintenance, and restoration checks, without enforcing machine-dependent latency or throughput thresholds. Any invalid or failed workload request saves the report and fails the command. The million-user run remains an independent manual validation.

Warmup checks the exact user IDs and order on the first page, the deep page and the email lookup. The query plans include both seek directions with the list fields returned by the API. After the timed workload, the JSON report records one credential maintenance invocation and one history collection run separately. Only the history collector sees a cutoff eight days ahead, so the fixture's unreferenced events are due. Event counts before and after collection are measured outside the timer. Each result includes elapsed time, SQL statements and D1 calls. A [batch counts as one D1 call](https://developers.cloudflare.com/d1/platform/limits/) even when it contains several statements.

Read the generated report together with the machine/runtime details, dataset composition, workload, concurrency, duration, errors, and query plans. Local throughput and latency numbers describe that specific run. Compare index use and behavior across dataset sizes; do not turn one local requests-per-second figure into a remote capacity claim. Test results must distinguish seeded volume, active workload, and concurrency.

Worker tests cover pagination boundaries, ownership, cursor rejection, concurrency-sensitive limits, expiry cleanup, and credential/security invariants. Browser tests exercise URL persistence, exact lookup, detail return, forward/back navigation, current-session marking, and revoking other sessions from a tail page containing only one record. Protocol and SDK tests remain necessary; faster list queries do not by themselves establish OAuth interoperability.

All automated database and email work remains local. Browser flows use a separate Miniflare at `http://localhost:5174` and generated state/mail under `work/e2e/<run-id>`. Test fixtures emulate Turnstile and reject external browser/API traffic; the Worker permits only a local request to its own JWKS endpoint for the native logout verifier. API automatic redirects are disabled. Neither the test-only browser widget nor the Miniflare delivery stub is imported by the production Worker. Remote resource creation, paid-environment traffic tests, production email, and deployment require their own explicit operator action.

## Recorded local validation

The [local benchmark report](benchmarks/local-scale.md) and [machine-readable measurements](benchmarks/local-scale.json) record the completed 2026-10-29 run (Asia/Shanghai). Each dataset used three 30-second mixed-workload stages at concurrency 1, 10, and 50. All 14,399 measured requests succeeded; warmup, grant setup, maintenance, and restoration checks are separate from those request counts.

| Registered users | Seeded SQLite size (MiB) | Measured requests | Errors | Restored session and refresh |
| ---: | ---: | ---: | ---: | --- |
| 10 | 0.35 | 4,617 | 0 | Passed |
| 100,000 | 120.04 | 5,133 | 0 | Passed |
| 1,000,000 | 1,208.92 | 4,649 | 0 | Passed |

These sizes include the associated fixture accounts, addresses, sessions, applications, grants, and token-rotation history; they are not a bytes-per-user guarantee. Indexed user-list and exact-lookup requests used four SQL statements, the indexed Origin probe and atomic limit operation used one, and native refresh used ten in this workload. Statement counts stayed the same across the three dataset sizes. They are not billed `rows_read` or `rows_written`.

Snapshot restoration checked SQLite integrity, foreign keys, the original user count, and the matching local authentication secret. A Worker started on the restored copy accepted the original session cookie and rotated the last native refresh token. Maintenance preserved the active session and grant in all three datasets. All outbound requests were intercepted locally; the blocked-request count was zero.

Read the full report for hardware, runtime versions, fixture composition, latency percentiles, and query plans. The results describe a local closed-loop mixed workload with test-only CAPTCHA/mail and suppressed terminal logs. They do not establish Cloudflare network latency, sustained production throughput, a production SLA, or a D1 bill. Data volume, active load, retention, deployment limits, and real-world latency must be evaluated separately for an actual deployment.

## 中文摘要

项目定位覆盖小团队到大型公开平台的独立部署；维护者只运行测试实例，不限制其他部署的用途。当前后端仅支持 D1，未接入 Hyperdrive 或外部 SQL。百万注册是数据量，不是百万并发或线上吞吐承诺。

三类列表改用有索引的签名游标，仅返回本页条数；用户可按 ID、用户名或主邮箱精准检索，应用按客户端 ID 或完整名称检索。URL 保留游标与检索，详情返回恢复列表位置。原生全量会话与用户列表入口关闭，原生撤销操作保留。

浏览器分页接口复用无状态的 OAuth 插件定义。每次请求都创建独立的认证上下文，通过 Better Auth 联表读取当前会话及用户。

维护任务合并检查 16 个队列和游标，有积压的队列按轮次各处理一页。更新游标时，页内偏移量为当前批量减一，最多跳过 2,499 个限流键或其他队列的 999 条记录，与积压深度无关。每次最多 20 批或 20 秒，保留 5 分钟安全缓冲。会话和 OAuth 令牌每批最多检查 1,000 条，其他过期队列中，限流键单独确定批量，其余每批最多 500 条。队列还有下一页且预算充足时，Worker 会等待 1 毫秒，让前台请求有机会执行。等待计入 20 秒预算。仍被引用的记录继续保留。

每轮按最多 2,500 个过期限流键起步。账号删除处理和队列检查合计耗时达到 30 毫秒时，首批就降至最多 1,000 个。清理任务在批次间主动让出执行时间后，如果等了至少 30 毫秒才恢复，后续限流键也降至每批最多 1,000 个。单轮内批量只减不增，下一轮重新判断。这两种耗时只能粗略反映负载。升级前请核对 [0028 索引迁移](upgrading.zh-CN.md#迁移与自有修改)。

即使没有订阅，账号变更也会产生业务事件。每次 Cron 在凭据维护和投递后单独[清理历史记录](webhooks.zh-CN.md)。过期业务事件每页最多检查 500 条，每次最多 40 页，达到 5 秒后不再启动下一页。若还有下一页且预算充足，清理器在奇数页后主动等待。整页事件都有投递记录引用时也会等待。已经提交给 D1 的批次可能在预算到期后才完成。前台和后台共享 D1，评估延迟时也应覆盖清理积压期间的请求。

限流通过原子 D1 操作执行，过期验证码、限流与令牌等记录由原 Worker 的有界定时任务清理，不新增 Cloudflare 资源。Cron 不删除用户邮箱；未验证辅助邮箱超过 24 小时后仍仅在再次添加同一地址时按既有规则惰性回收。迁移包含回调元数据和日期预处理及结构检查；更新前备份，恢复演练仅在隔离目录进行。

`pnpm test:scale` 默认使用 10、10 万、100 万注册数据量，30 秒窗口和 1/10/50 并发档位。可用 `--sizes=10,10000 --duration=30` 缩小运行。结果位于独立 `work/scale/<run-id>`，只代表本机运行。测试不创建付费资源，不发送真实邮件。

当每档时长超过 30 秒时，`report.json` 的 `sizes[].stages[]` 会记录开始时间，并按请求发起时间每 30 秒统计混合负载和用户深分页各自的请求数、错误数及 p50、p95、p99。末段可能不足 30 秒，比较前请核对时长和样本数。`--duration=300` 会在每个并发档位运行 5 分钟。

常规 CI 在构建后执行 `pnpm test:scale --sizes=10,10000 --duration=3`，沿用混合操作、三个并发档位、维护和恢复检查，不设置依赖机器性能的延迟或吞吐阈值。报告分别记录凭据和事件清理的耗时、SQL 条数与 D1 调用次数。仅事件清理测试将截止时间向前推进 8 天，前后计数不计入耗时。负载请求无效或失败时会保存报告并让命令失败退出。百万任务仍独立手动运行。

本次三个规模已全部完成，共 14,399 次混合请求，零错误；三个规模的备份恢复后认证、刷新令牌轮换及数据一致性检查均通过。百万用户夹具的初始 SQLite 文件约 1,209 MiB，包含关联数据和索引。详见[本地报告](benchmarks/local-scale.md)；这不等于百万并发，也不能推算线上 SLA 或实际账单。
