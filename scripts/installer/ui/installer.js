'use strict';

const copy = {
    title: ['Connect to Cloudflare', '连接 Cloudflare'],
    instance: ['Instance', '实例信息'], review: ['Review plan', '确认计划'], deploy: ['Apply', '执行计划'], finish: ['Finish', '完成'],
    private: ['Local session', '本机会话'],
    privacy: ['Your token goes only to Cloudflare through this computer. The installer never saves it to disk.', '令牌仅通过这台电脑发送至 Cloudflare，安装器不会将其写入磁盘。'],
    install: ['New installation', '全新安装'], update: ['Update or verify', '更新或验证'],
    newHelp: ['Prepare an active zone, Workers Paid, R2 and Email Sending. Use a new Worker name. You can resume with the same details.', '请先准备有效站点、Workers Paid、R2 和 Email Sending。选择新的 Worker 名称。中断后填写相同信息即可继续。'],
    updateHelp: ['Use this package to check an installed instance. Keep a database recovery point and backups of both buckets before updating.', '检查已安装的实例。更新前请记录数据库恢复点，并备份两个存储桶。'],
    account: ['Cloudflare account ID', 'Cloudflare 账号 ID'], worker: ['Worker name', 'Worker 名称'],
    domain: ['Login domain', '登录域名'], email: ['Administrator email', '管理员邮箱'],
    sendingDomain: ['Sending domain', '发信域名'], missingDns: ['Missing DNS records', '待补充的 DNS 记录'],
    token: ['Short-lived API token', '短期 API 令牌'], permissions: ['Required permissions', '所需权限'],
    scopes: ['Limit the token to the intended account. Grant Workers Scripts, D1 and Workers R2 Storage edit access.', '限定目标账号，授予 Workers Scripts、D1 和 Workers R2 Storage 编辑权限。'],
    extra: [' For installation, add Turnstile and Email Sending edit on this account. On the login zone, grant Zone read and DNS edit.', ' 安装还需账号的 Turnstile 和 Email Sending 编辑权限，以及目标站点的 Zone 读取和 DNS 编辑权限。'],
    create: ['Create a user API token ↗', '创建用户 API 令牌 ↗'],
    check: ['Review plan', '检查安装计划'], checking: ['Checking the target…', '正在检查目标…'],
    expiry: ['Closes after 15 minutes of inactivity.', '闲置 15 分钟后自动关闭。'],
    close: ['End session', '结束会话'], closed: ['Session ended. Close this tab.', '会话已结束，可以关闭此页面。'],
    back: ['Back', '返回'], keepOpen: ['Keep the installer running until verification finishes.', '请保持安装器运行，直至验证完成。'],
    version: ['Version', '版本'], changes: ['Database changes', '数据库变更'], none: ['None', '无'],
    bucketNames: ['R2 buckets', 'R2 存储桶'], dbName: ['D1 database', 'D1 数据库'], delivery: ['Public media', '公开媒体'],
    ready: ['Your instance is ready', '实例已就绪'], createAdmin: ['Create administrator ↗', '创建管理员 ↗'],
    open: ['Open Loginflare ↗', '打开 Loginflare ↗'], claimed: ['All checks passed. The target build is serving requests.', '检查通过，目标版本正在提供服务。'],
    unclaimed: ['Open the login domain to send a setup link to the administrator mailbox. The link expires in 20 minutes.', '打开登录域名，向管理员邮箱发送一次性安装链接。链接有效期为 20 分钟。'],
    noWrites: ['No changes were made during this check.', '本次检查未写入任何内容。'],
    effects: ['Creates one Worker, one D1 database and two R2 buckets. Configures the login domain, email DNS, Turnstile and scheduled maintenance. Cloudflare usage charges may apply.', '将创建一个 Worker、一个 D1 数据库和两个 R2 桶，并配置登录域名、发信 DNS、Turnstile 和定时维护。资源使用可能产生 Cloudflare 费用。'],
    updateEffects: ['Applies listed migrations and publishes the new Worker with its assets. A Worker rollback cannot restore D1 or R2.', '将执行列出的数据库变更并发布 Worker 和静态资源。回滚 Worker 无法还原 D1 和 R2。'],
    resumeEffects: ['Checks the existing resources and continues the interrupted deployment. Completed migrations are kept.', '核对已创建的资源，继续中断的部署。已完成的迁移将保留。'],
    verifyEffects: ['Checks the running version, database, storage and service health. No changes will be made.', '只读验证运行版本、数据库、存储和服务健康状态。'],
    installButton: ['Install Loginflare', '安装 Loginflare'], resumeButton: ['Resume', '继续部署'],
    verifyButton: ['Verify', '开始验证'], updateButton: ['Apply update', '执行更新'],
    issue: ['Unable to continue', '暂时无法继续'],
    workerStage: ['Creating the Worker', '正在创建 Worker'], database: ['Creating the database', '正在创建数据库'],
    storage: ['Checking storage', '正在核对存储'], migrating: ['Checking migrations', '正在检查迁移'],
    migration: ['Applying database changes', '正在应用数据库变更'], mail: ['Preparing email and checking DNS', '正在配置发信并检查 DNS'],
    security: ['Setting up Turnstile and private keys', '正在配置 Turnstile 和实例密钥'],
    assets: ['Uploading static files', '正在上传静态文件'], publishing: ['Publishing the Worker', '正在发布 Worker'],
    published: ['Checking the deployment', '正在核对已发布版本'],
    'post-processing': ['Completing deployment', '正在完成部署'], domainStage: ['Checking the domain and schedule', '正在核对域名和定时任务'],
    verifying: ['Verifying the running service', '正在验证运行中的服务'], verified: ['Verified', '验证通过'],
    SESSION: ['Reopen the installer to start a new local session.', '请重新打开安装器，启动新的本机会话。'],
    TOKEN: ['Enter a valid short-lived API token.', '请输入有效的短期 API 令牌。'],
    ACCOUNT: ['Use a 32-character Cloudflare account ID.', '请输入 32 位 Cloudflare 账号 ID。'],
    WORKER: ['Use 2–42 lowercase letters, digits or internal hyphens. Start with a letter.', '名称须为 2–42 位，以小写字母开头，可包含数字和内部连字符。'],
    DOMAIN: ['Enter a valid login hostname, separate from the sending domain.', '请输入有效的登录主机名，并与发信域名分开。'],
    EMAIL_ADDRESS: ['Check the administrator email address.', '请检查管理员邮箱。'],
    ZONE: ['Check that the zone is active and belongs to the selected account.', '请检查站点是否已激活并属于目标账号。'],
    PERMISSION: ['Check the token, expiry, resource scope and listed permissions.', '请核对令牌、有效期、资源范围和所列权限。'],
    WORKER_CONFLICT: ['That name is already in use. Check the account and installation details.', '该名称已被使用，请核对账号和安装信息。'],
    DOMAIN_CONFLICT: ['The hostname is assigned to a different service or disabled.', '域名已被其他服务使用或处于停用状态。'],
    DNS_CONFLICT: ['Inspect the conflicting DNS record in Cloudflare. No conflicting record was replaced.', '请在 Cloudflare 中核对冲突的 DNS 记录。安装器没有覆盖冲突记录。'],
    EMAIL_PENDING: ['Email verification is pending. Resume with the same details after DNS propagates.', '等待发信域名验证。DNS 生效后，用相同信息继续安装。'],
    STALE: ['The target changed. Review a new plan.', '目标状态发生变化，请重新检查计划。'],
    NOT_INSTALLED: ['Check the account and Worker name. For incomplete installations, enter the original details.', '请核对账号和 Worker 名称。未完成安装时请填写原安装信息。'],
    ALREADY_INSTALLED: ['Select Update or verify for an existing installation.', '请为已有实例选择「更新或验证」。'],
    DOWNGRADE: ['A newer version is already installed. Get the latest package.', '已安装更高版本，请下载最新安装器。'],
    REVISION: ['The same version has a different digest. Verify the package source.', '同版本的发行包摘要不同，请核对来源。'],
    LIMIT: ['Wait for the Cloudflare rate limit to clear before retrying.', '请求已达 Cloudflare 限额，请稍后重试。'],
    LOCKED: ['Another operation has the release lock. Wait for it to finish or the 15-minute lease to expire.', '另一次操作占用发布锁，请等待操作结束或 15 分钟锁定期到期。'],
    PREFLIGHT: ['Check the deployment lock, instance identity and migration history.', '请检查部署锁、实例归属和迁移历史。'],
    BINDINGS: ['Check the active Worker’s database, buckets, email, static assets and rate limiter.', '请检查活动 Worker 的数据库、存储桶、发信、静态资源和限流绑定。'],
    BUCKET_PUBLIC: ['Check public access on both buckets. Keep the private bucket isolated.', '请核对两个存储桶的公开访问设置，密钥桶必须私有。'],
    KEYS: ['Check the original private bucket and installation record.', '请核对原密钥桶和安装记录。'],
    UNFINISHED: ['Resume with the package used in the interrupted deployment.', '请使用上次中断部署时的安装器继续操作。'],
    INCOMPLETE: ['Cloudflare returned an incomplete list. Check permissions, then review the plan again.', 'Cloudflare 返回的资源清单不完整。请检查权限后重新查看计划。'],
    NETWORK: ['Cloudflare could not confirm a request. Check the target before retrying.', '未能从 Cloudflare 确认请求结果，请先核对目标状态再重试。'],
    DATABASE: ['Check the original D1 database and release record.', '请核对原 D1 数据库和发行记录。'],
    BUCKET_MISSING: ['Restore the original R2 bucket before proceeding.', '请先恢复缺失的原始 R2 存储桶。'],
    MIGRATION: ['Check the failed D1 migration before retrying.', '请核对失败的 D1 数据库变更后重试。'],
    DRIFT: ['Check the active build and its settings against the release record.', '请核对活动版本及其设置与发布记录是否一致。'],
    NOT_ACTIVE: ['The new build is not serving all traffic yet. Check the active deployment before resuming.', '新版本尚未承接全部流量。请核对活动部署后再继续。'],
    IDENTITY: ['Check the original domain, administrator and installation record.', '请核对原登录域名、管理员及安装记录。'],
    EMAIL: ['Check Email Sending and its DNS preview for this zone.', '请核对站点的 Email Sending 和发信 DNS 预览。'],
    SPLIT: ['Complete the traffic rollout in Cloudflare first.', '请先在 Cloudflare 完成流量切换。'],
    SCHEDULE: ['Check the maintenance schedule in Cloudflare.', '请检查 Cloudflare 的定时维护配置。'],
    HEALTH: ['Check the active deployment, domain and TLS, then resume.', '请检查活动部署、域名和 TLS 状态后继续。'],
    DOMAIN_MISSING: ['Restore the original Worker domain.', '请先恢复原 Worker 登录域名。'],
    SETUP: ['Check the login domain and private bucket before trying again.', '请核对登录域名和密钥桶后重试。'],
    WIDGET: ['Check the Turnstile widget and its allowed domain.', '请检查 Turnstile 组件与允许的域名。'],
    MEDIA: ['Check the media domain and its security headers.', '请核对媒体域名及安全响应头。'],
    failure: ['Check Cloudflare and review a new plan before retrying. Changes may already have taken effect.', '请先核对 Cloudflare 资源与部署状态，再重新检查计划。部分操作可能已经生效。'],
};
const $ = (selector) => document.querySelector(selector);
let chinese = navigator.language.startsWith('zh');
const t = (key) => copy[key][chinese ? 1 : 0];
const session = location.hash.slice(1);
history.replaceState(null, '', '/');
const form = $('#connection');
const sections = [form, $('#preview'), $('#running'), $('#result')];
let step = 0, report, result, stage, error, checking = false, closed = false;
const installing = () => form.elements.mode.value === 'install';

async function send(action, data = {}) {
    let response;
    try {
        response = await fetch('/api/' + action, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Loginflare-Session': session },
            body: JSON.stringify(data),
        });
    } catch { throw { code: 'SESSION' }; }
    if (response.status === 403) throw { code: 'SESSION' };
    const value = await response.json();
    if (!response.ok) throw value;
    return value;
}

function show() {
    document.documentElement.lang = chinese ? 'zh-CN' : 'en';
    $('#language span').textContent = chinese ? 'English' : '简体中文';
    for (const element of document.querySelectorAll('[data-text]')) element.textContent = t(element.dataset.text);
    $('#steps').querySelectorAll('li').forEach((item, index) => {
        item.classList.toggle('done', index < step);
        item.querySelector('span').textContent = index < step ? '✓' : index + 1;
        if (index === step) item.setAttribute('aria-current', 'step');
        else item.removeAttribute('aria-current');
    });
    $('h1').textContent = t(closed ? 'closed' : ['title', 'review', 'deploy', 'ready'][step]);
    sections.forEach((section, i) => { section.hidden = closed || step !== i; });
    $('#close').disabled = closed || checking || step === 2;
    $('#failure').hidden = !error;
    if (error) {
        $('#failure strong').textContent = t('issue');
        $('#failure p').textContent = Object.hasOwn(copy, error.code) ? t(error.code) : (!chinese && error.message || t('failure'));
        $('#failure code').textContent = [error.code, error.detail].filter(Boolean).join(' · ');
    }
    $('fieldset').disabled = checking;
    $('#status').textContent = checking ? t('checking') : '';
    $('#new').hidden = !installing();
    for (const field of $('#new').querySelectorAll('input')) field.disabled = !installing();
    $('#intro').textContent = t(installing() ? 'newHelp' : 'updateHelp');
    $('#scopes').textContent = t('scopes') + (installing() ? t('extra') : '');
    if (step === 1) {
        const { action, account, worker, origin, current, version, migrations } = report;
        $('#description').textContent = t('noWrites');
        const list = $('dl');
        list.replaceChildren();
        const rows = [['account', account], ['worker', worker], ['domain', origin]];
        if (installing()) rows.push(['email', form.elements.email.value.trim().toLowerCase()]);
        if (report.sendingDomain) rows.push(['sendingDomain', report.sendingDomain],
            ['missingDns', report.missingDns.map((item) => item.toUpperCase()).join(', ') || t('none')]);
        if (report.database) rows.push(['dbName', report.database], ['bucketNames', report.avatars + ', ' + report.privateBucket]);
        if (report.media) rows.push(['delivery', report.media]);
        rows.push(['version', current && current !== version ? current + ' → ' + version : version],
            ['changes', migrations.join(', ') || t('none')]);
        for (const [key, value] of rows) {
            for (const [tag, text] of [['dt', t(key)], ['dd', value]]) {
                const element = document.createElement(tag);
                element.textContent = text;
                if (tag === 'dd' && key === 'account') element.className = 'identifier';
                list.append(element);
            }
        }
        $('#impact').textContent = t(action === 'install' ? 'effects' : action + 'Effects');
        $('#confirm').textContent = t(action + 'Button');
    }
    if (step === 2) $('#stage').textContent = t(['domain', 'worker'].includes(stage) ? stage + 'Stage' : stage || 'checking');
    if (step === 3) {
        $('#outcome').textContent = t(result.completed ? 'claimed' : 'unclaimed');
        $('#visit').textContent = t(result.completed ? 'open' : 'createAdmin');
        $('#visit').href = result.url;
    }
}

function values() {
    const { account, worker, domain, email, credential } = form.elements;
    const input = { account: account.value.trim(), worker: worker.value.trim() };
    if (installing()) Object.assign(input, { domain: domain.value.trim(), email: email.value.trim() });
    return { input, token: credential.value.trim() };
}

function move(index, failure) {
    step = index;
    error = failure;
    show();
    $('h1').focus();
}

$('#language').onclick = () => { chinese = !chinese; show(); };
form.onchange = () => { error = undefined; show(); };
form.onsubmit = async (event) => {
    event.preventDefault();
    if (checking) return;
    const fields = values();
    checking = true;
    error = undefined;
    show();
    try { report = await send('plan', fields); }
    catch (failure) { error = failure; }
    checking = false;
    move(error ? 0 : 1, error);
};
$('#back').onclick = () => move(0);
$('#confirm').onclick = async () => {
    if (step !== 1) return;
    stage = 'checking';
    move(2);
    const interval = setInterval(async () => {
        try {
            const info = await send('info');
            if (step === 2 && info.busy) { stage = info.stage; show(); }
        } catch { /* The original operation determines the outcome. */ }
    }, 900);
    try {
        result = await send('apply', { ...values(), proof: report.proof });
        form.reset();
        move(3);
    } catch (failure) { move(0, failure); }
    finally { clearInterval(interval); }
};
$('#close').onclick = async () => {
    form.reset();
    try { await send('close'); } catch { /* The session may have expired. */ }
    closed = true;
    move(0);
};
window.addEventListener('pagehide', () => { form.reset(); });
send('info').then((info) => {
    $('#version').textContent = 'v' + info.version;
    show();
}).catch((failure) => {
    closed = true;
    move(0, failure);
});
