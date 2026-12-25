import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { newerVersion, stableVersion } from '../../src/shared/releases.ts';
import { migrateAvatarUrls, publicAssetsBase } from '../public-assets.mjs';
import { release } from '../releases.mjs';
import { inspectUpgrade, verifyActiveWorker, verifyPublished, verifyUpgradeSchema } from '../upgrade-state.mjs';
import { boundedText, ensure, InstallerError } from './cloudflare.mjs';
import { digest } from './payload.mjs';
import { attachDomain, domainStatus, findZone, initialize, prepareMail, previewMail, storage, validDomain, verifyKeys } from './provision.mjs';
import { activeVersion, createWorker, ownerTag, uploadAssets, versionBody, workerDetails } from './worker.mjs';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sql = async (query, statement) => (await query([{ sql: statement, params: [] }]))[0].results[0];

export function readTarget(input) {
    ensure(input && typeof input === 'object' && !Array.isArray(input)
        && Object.keys(input).every((key) => ['account', 'worker', 'domain', 'email', 'media'].includes(key) && typeof input[key] === 'string'),
    'INPUT', 'Check the installation fields.');
    const { account, worker: name, media } = input;
    ensure(/^[a-f0-9]{32}$/.test(account ?? ''), 'ACCOUNT', 'Enter the 32-character Cloudflare account ID.');
    ensure(/^[a-z][a-z0-9-]{0,40}[a-z0-9]$/.test(name ?? '') && !/^[a-f0-9]{32}$/.test(name),
        'WORKER', 'Use 2–42 lowercase letters, numbers or internal hyphens. Start with a letter.');
    if (input.domain === undefined && input.email === undefined) return { account, name, media };
    const host = input.domain?.toLowerCase(), email = input.email?.toLowerCase();
    ensure(validDomain(host), 'DOMAIN', 'Enter a login hostname such as auth.example.com.');
    ensure(email?.length <= 254 && /^[a-z0-9](?:[a-z0-9_+.'-]{0,62}[a-z0-9_+'-])?@/.test(email)
        && !email.includes('..') && validDomain(email.split('@').slice(1).join('@')), 'EMAIL_ADDRESS', 'Enter a valid administrator email address.');
    ensure(!media, 'MEDIA', 'Set up the optional public media domain after installation.');
    return { account, name, origin: `https://${host}`, email };
}

function names(name, instanceId) {
    const suffix = instanceId.replaceAll('-', '').slice(0, 12);
    return { databaseName: `${name}-db-${suffix}`, avatars: `${name}-media-${suffix}`, privateBucket: `${name}-keys-${suffix}` };
}

async function databaseFor(client, databaseName) {
    const items = await client.list(`/accounts/${client.account}/d1/database?name=${databaseName}`);
    const matches = items.filter((item) => item.name === databaseName);
    ensure(matches.length <= 1 && (!matches.length || uuid.test(matches[0].uuid)), 'DATABASE', 'Cannot identify a unique database.');
    return matches[0]?.uuid;
}

function identity({ account, name }, worker) {
    ensure(Array.isArray(worker.tags) && worker.tags.filter((tag) => tag.startsWith('loginflare-')).length === 1
        && worker.tags.filter((tag) => tag.startsWith('owner-')).length === 1, 'WORKER_CONFLICT', 'The Worker identity is missing or ambiguous.');
    const instanceId = worker.tags.find((tag) => tag.startsWith('loginflare-'))?.slice('loginflare-'.length);
    const owner = worker.tags.find((tag) => tag.startsWith('owner-'));
    ensure(uuid.test(instanceId) && /^owner-[a-f0-9]{64}$/.test(owner) && worker.name === name,
        'WORKER_CONFLICT', 'This name is in use. Only instances created by the installer can be managed.');
    return { account, name, workerId: worker.id, instanceId, owner, ...names(name, instanceId) };
}

async function readRecord(query) {
    const metadata = await sql(query, "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'lfReleaseTarget'");
    if (!metadata) return null;
    const row = await sql(query, 'SELECT identity FROM lfReleaseTarget WHERE id = 1');
    ensure(row?.identity, 'DATABASE', 'The database has no installation identity.');
    return JSON.parse(row.identity);
}

// A provider may serialize the same D1 row in a different property order.
const deploymentState = (row) => row ? [row.version, row.commitSha, row.payload, row.build, row.previousId, row.media, row.stage, row.updatedAt] : null;

function planFor(data, state) {
    const { target, active, report, action, media, completed } = state;
    const { approved, ...mail } = state.mail ?? {};
    const plan = {
        action, account: target.account, worker: target.name, origin: target.origin,
        current: active?.version ?? null, version: data.version, digest: data.digest,
        media, migrations: report?.pending.map((item) => item.name) ?? data.bundle.migrations.map((item) => item.name),
        database: target.databaseName ?? null, avatars: target.avatars ?? null, privateBucket: target.privateBucket ?? null,
        completed, stage: report?.deployment?.stage ?? null, ...mail,
    };
    const proof = digest(JSON.stringify([plan, target, active?.id, deploymentState(report?.deployment), approved]));
    return { ...state, plan: { ...plan, proof } };
}

async function inspect(data, client, input, { request = fetch } = {}) {
    const { account, name, origin, email, media: selected } = readTarget(input);
    ensure(client.account === account, 'ACCOUNT', 'The API client targets a different account.');
    const worker = await workerDetails(client.api, name);
    let zone, owner;
    if (origin) {
        owner = ownerTag(account, name, origin, email);
        ensure(!worker || worker.tags?.includes(owner), 'WORKER_CONFLICT', 'This name is already in use. Check the original installation settings.');
        zone = await findZone(client, new URL(origin).hostname);
    }
    if (!worker) {
        ensure(origin, 'NOT_INSTALLED', 'No managed Worker with this name was found.');
        const target = { account, name, origin, owner, ...zone };
        ensure(!await domainStatus(client, target, true), 'DOMAIN_CONFLICT', 'The hostname is already attached.');
        const mail = await previewMail(client, target);
        return planFor(data, { target, action: 'install', media: '', completed: false, mail });
    }

    const base = identity({ account, name }, worker);
    const database = await databaseFor(client, base.databaseName);
    const query = database ? client.database(database) : null;
    const record = query && await readRecord(query);
    const active = await activeVersion(client.api, worker, { ...base, database });
    ensure(record || (origin && !active), 'DATABASE', 'Cannot locate the original installation record. Restore the database before continuing.');
    const target = { ...base, origin: origin ?? record.origin, zone: zone?.zone ?? record.zone, zoneName: zone?.zoneName ?? record.zoneName, database };
    ensure(validDomain(target.zoneName) && /^[a-f0-9]{32}$/.test(target.zone) && target.origin?.startsWith('https://')
        && validDomain(target.origin.slice(8)) && (target.origin.slice(8) === target.zoneName || target.origin.endsWith('.' + target.zoneName)),
    'IDENTITY', 'The recorded login domain is not valid.');
    const report = query && await inspectUpgrade({ query, target, migrations: data.bundle.migrations,
        online: data.online, version: data.version, commit: data.commit });
    ensure(!report?.lockExpiresAt, 'LOCKED', 'Another release owns the database. Check the deployment and wait for the lease to end.');
    ensure(!report?.blockers.length, 'PREFLIGHT', 'The database is locked, belongs to another instance or has an incompatible migration history.');
    const prior = report?.deployment;
    const promoted = Boolean(prior && prior.stage !== 'verified' && active && prior.build === active.build);
    if (prior?.stage === 'verified') {
        ensure(!origin, 'ALREADY_INSTALLED', 'Use Update for an existing installation.');
    } else {
        ensure(!prior || (prior.payload === data.digest && prior.version === data.version && prior.commitSha === data.commit), 'UNFINISHED', 'Resume the interrupted installation with its original package.');
        ensure(origin || active, 'NOT_INSTALLED', 'Resume with the original login domain and administrator email.');
    }
    if (prior?.stage === 'verified' || promoted) {
        try { verifyActiveWorker(active, prior); }
        catch { throw new InstallerError('DRIFT', 'The active Worker differs from the recorded build.'); }
        ensure(prior.payload === active.digest && prior.media === active.media,
            'DRIFT', 'The running package differs from the recorded release.');
    } else {
        ensure(!active && !prior || (['migrating', 'publishing'].includes(prior?.stage) && prior.previousId === (active?.id ?? '')),
            'DRIFT', 'A different Worker version became active during this operation.');
    }
    if (active) {
        ensure(stableVersion(active.version) && !newerVersion(active.version, data.version), 'DOWNGRADE', 'A package cannot downgrade this installation.');
        ensure(active.version !== data.version || active.digest === data.digest, 'REVISION', 'This version already has a different release digest.');
    }
    const installed = report?.installation === 'existing' ? await sql(query, 'SELECT instanceId, origin, zoneName, adminEmail, completedAt, fingerprint FROM lfInstallation WHERE id = 1') : null;
    ensure(!installed || (installed.instanceId === target.instanceId && installed.origin === target.origin && installed.zoneName === target.zoneName
        && target.owner === ownerTag(account, name, target.origin, installed.adminEmail)),
        'IDENTITY', 'The installation no longer matches its database.');
    ensure(installed || (origin && !active), 'KEYS', 'The installation record is missing. Restore the original private material and database.');
    const unfinished = prior && prior.stage !== 'verified';
    let media;
    try { media = publicAssetsBase(selected ?? (unfinished ? prior.media : active?.media), false, target.origin) ?? ''; }
    catch { throw new InstallerError('MEDIA', 'Use a separate HTTPS media origin without a path or trailing slash.'); }
    ensure(!unfinished || prior.media === media, 'UNFINISHED', 'Resume with the original media setting.');
    if (installed) {
        await storage(client.api, target, media, false, request);
        await verifyKeys(client.api, target, installed.fingerprint);
    }
    await domainStatus(client, target, Boolean(origin));
    const action = prior?.stage !== 'verified' ? 'resume' : active.digest !== data.digest ? 'update'
        : media !== active.media ? 'configure' : 'verify';
    const mail = !installed ? await previewMail(client, target) : undefined;
    return planFor(data, { target, worker, active, query, report, action, media, installed, promoted, mail, completed: Boolean(installed?.completedAt) });
}

export async function plan(data, client, input, options) {
    return (await inspect(data, client, input, options)).plan;
}

async function schedulesMatch(api, target, data) {
    const { schedules } = await api(`/workers/scripts/${target.name}/schedules`);
    ensure(Array.isArray(schedules), 'SCHEDULE', 'Cannot inspect scheduled maintenance.');
    const expected = data.config.triggers.crons;
    return schedules.length === expected.length && expected.every((cron) => schedules.some((item) => item.cron === cron));
}

async function confirmActive(client, target, data, build, media, previousId, pause = wait) {
    // Wait only for propagation of an accepted publish. Never submit another version here.
    const delays = previousId === undefined ? [] : [1000, 2000, 3000, 5000, 8000];
    for (let attempt = 0; ; attempt++) {
        const worker = await workerDetails(client.api, target.name);
        ensure(worker?.id === target.workerId, 'STALE', 'The target Worker changed.');
        const active = await activeVersion(client.api, worker, target);
        if (active?.digest === data.digest && active.build === build && active.commit === data.commit
            && active.version === data.version && active.media === media) return;
        if (attempt === delays.length || (active && active.id !== previousId)) {
            throw new InstallerError('NOT_ACTIVE', 'The expected build is not serving all traffic. Check the deployment before retrying.');
        }
        await pause(delays[attempt]);
    }
}

async function confirmPublished(client, target, data, query, build, media, { request = fetch, pause }) {
    await confirmActive(client, target, data, build, media);
    await verifyUpgradeSchema(query, data.bundle);
    await storage(client.api, target, media, false, request);
    await domainStatus(client, target, false);
    ensure(await schedulesMatch(client.api, target, data), 'SCHEDULE', 'Check scheduled maintenance triggers.');
    const row = await sql(query, 'SELECT instanceId, origin, adminEmail, completedAt FROM lfInstallation WHERE id = 1');
    ensure(row?.instanceId === target.instanceId && row.origin === target.origin
        && target.owner === ownerTag(target.account, target.name, target.origin, row.adminEmail),
    'IDENTITY', 'The installation changed during verification.');
    const installed = Boolean(row.completedAt);
    try { await verifyPublished(target.origin, build, { installed, request, pause }); }
    catch { throw new InstallerError('HEALTH', 'The target Worker did not confirm readiness. Check the hostname, TLS and active deployment.'); }
    if (!installed) {
        const response = await request(target.origin + '/api/setup/status', { redirect: 'error', signal: AbortSignal.timeout(10_000) });
        const status = response.ok && JSON.parse(await boundedText(response, 16_384));
        ensure(status?.canonical && status.publicUrl === target.origin, 'SETUP', 'The login domain is not ready to create its first administrator.');
    }
    return { build, version: data.version, url: target.origin + (installed ? '/' : '/setup'), completed: installed };
}

export async function verify(data, client, input, options = {}) {
    const state = await inspect(data, client, input, options);
    ensure(state.action === 'verify', 'NOT_CURRENT', 'This installation does not match the package. Review its plan.');
    return confirmPublished(client, state.target, data, state.query, state.active.build, state.media, options);
}

// Recompute the plan, including the current deployment and the database ledger, on every confirmation.
export async function apply(data, client, input, proof, options = {}) {
    const { progress = () => {}, request = fetch, pause } = options;
    const state = await inspect(data, client, input, options);
    ensure(proof && state.plan.proof === proof, 'STALE', 'The plan changed. Review it again before continuing.');
    if (state.action === 'verify') return confirmPublished(client, state.target, data, state.query, state.active.build, state.media, options);
    const { api } = client;
    let { target, worker } = state;
    const { media, active } = state;
    const { email } = readTarget(input);
    if (!worker) {
        progress('worker');
        target.instanceId = randomUUID();
        worker = await createWorker(api, target, data.config);
        target = { ...identity(target, worker), origin: target.origin, zone: target.zone, zoneName: target.zoneName };
    }
    if (!target.database) {
        progress('database');
        const db = await api('/d1/database', { method: 'POST', body: { name: target.databaseName } });
        ensure(db.name === target.databaseName && uuid.test(db.uuid), 'DATABASE', 'Could not confirm database creation.');
        target = { ...target, database: db.uuid };
    }
    const query = client.database(target.database);
    const unchanged = async () => {
        const current = await workerDetails(api, target.name);
        ensure(current?.id === worker.id && current.tags?.includes(target.owner), 'STALE', 'The target Worker changed.');
        const version = await activeVersion(api, current, target);
        ensure(version?.id === active?.id, 'STALE', 'A different Worker deployment is now active.');
    };
    const build = state.promoted ? active.build : randomUUID();
    let jwt, result, checked = false;
    const published = await release({
        query, target, migrations: data.bundle.migrations, online: data.online, progress,
        promoted: state.promoted,
        deployment: { version: data.version, commit: data.commit, digest: data.digest, build, media,
            previousId: state.promoted ? state.report.deployment.previousId : active?.id ?? '' },
        isCurrent: async () => {
            const current = await workerDetails(api, target.name);
            return current?.id === worker.id && current.tags?.includes(target.owner);
        },
        verify: async () => {
            await unchanged();
            if (checked) return;
            const locked = await inspectUpgrade({ query, target, migrations: data.bundle.migrations, online: data.online,
                version: data.version, commit: data.commit, waitForLock: true });
            ensure(!locked.blockers.length && JSON.stringify(deploymentState(locked.deployment)) === JSON.stringify(deploymentState(state.report?.deployment))
                && JSON.stringify(locked.pending.map((m) => m.name)) === JSON.stringify(state.plan.migrations),
            'STALE', 'The database changed between preflight and acquiring the release lock.');
            checked = true;
        },
        prepare: async () => {
            progress('storage');
            await storage(api, target, media, !state.installed, request);
        },
        checkSchema: async () => {
            await verifyUpgradeSchema(query, data.bundle);
            if (!state.installed) {
                progress('mail');
                await prepareMail(client, target, state.mail.approved, pause);
                progress('security');
                await initialize(client, target, query, email);
            }
            progress('assets');
            jwt = await uploadAssets(api, target.name, data.assets);
        },
        publish: async () => {
            await api(`/workers/workers/${worker.id}/versions?deploy=true`, {
                method: 'POST', body: versionBody(data, target, build, jwt, media),
            });
        },
        afterPublish: async () => {
            await confirmActive(client, target, data, build, media, state.promoted ? undefined : active?.id ?? '', pause);
            progress('domain');
            if (email) await attachDomain(client, target);
            if (!await schedulesMatch(api, target, data)) {
                await api(`/workers/scripts/${target.name}/schedules`, { method: 'PUT',
                    body: data.config.triggers.crons.map((cron) => ({ cron })) });
            }
            if (state.completed && (media !== active.media || state.promoted)) {
                await migrateAvatarUrls(query, media || target.origin + '/avatars');
            }
        },
        checkPublished: async () => {
            result = await confirmPublished(client, target, data, query, build, media, options);
        },
    });
    ensure(published, 'STALE', 'The target changed. Review a fresh plan.');
    return result;
}

export function diagnostic(error) {
    if (error?.cause instanceof InstallerError && /^Migration [\w.-]+ failed:/.test(error.message)) {
        return { code: 'MIGRATION', message: 'A migration failed. Check D1 and review the plan before retrying.', detail: error.message.split(' ')[1] };
    }
    if (error instanceof InstallerError) return { code: error.code, message: error.message, detail: error.detail };
    return { code: 'CHECK_FAILED', message: 'Cannot confirm the release. Check the target, migration history and service health before retrying.' };
}
