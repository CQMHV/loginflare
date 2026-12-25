import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from './payload.mjs';
import { apply, plan, readTarget, verify } from './manage.mjs';
import { account, fixture, input, origin, sample, token, update, worker } from './fixture.mjs';

const preview = (c, fields = input, pkg = sample) => plan(pkg, c.client, fields, c.options);
const run = async (c, fields = input, pkg = sample, proof) =>
    apply(pkg, c.client, fields, proof ?? (await preview(c, fields, pkg)).proof, c.options);
const count = (c, suffix) => c.writes.filter((call) => call.endsWith(suffix)).length;
const [major, minor, patch] = sample.version.split('.').map(Number);
const next = { ...sample, version: `${major}.${minor}.${patch + 1}`, commit: '2'.repeat(40), digest: digest('next release') };

test('installation preview is read only, requires explicit confirmation and normalizes host and mailbox', async (t) => {
    const c = fixture(t);
    const report = await preview(c);
    assert.equal(report.action, 'install');
    assert.equal(report.origin, origin);
    assert.equal(report.migrations.length, sample.bundle.migrations.length);
    assert.equal(report.proof, (await preview(c, { ...input, domain: input.domain.toUpperCase(), email: input.email.toUpperCase() })).proof);
    assert.ok(!JSON.stringify(report).includes(token));
    await assert.rejects(run(c, input, sample, 'f'.repeat(64)), { code: 'STALE' });
    await assert.rejects(run(c, { ...input, email: 'changed@example.com' }, sample, report.proof), { code: 'STALE' });
    await assert.rejects(run(c, input, next, report.proof), { code: 'STALE' });
    await assert.rejects(preview(c, update), { code: 'NOT_INSTALLED' });
    assert.deepEqual(c.writes, []);
    assert.equal(c.db.prepare('SELECT count(*) n FROM sqlite_schema').get().n, 0);
});

test('fresh install publishes modules and assets, binds isolated storage, and verifies without further writes', async (t) => {
    const c = fixture(t);
    c.dns.push({ ...c.records[0], content: 'MAIL.CLOUDFLARE.TEST.' }, { ...c.records[1], content: '"v=spf1 " "include:example.com ~all"' });
    const result = await run(c);
    assert.equal(result.completed, false);
    assert.equal(result.url, origin + '/setup');
    assert.equal(c.dns.length, 3);
    assert.equal(c.widgets.length, 1);
    assert.equal(c.buckets.size, 2);
    assert.equal(c.binding('DB').database_id, c.database.uuid);
    assert.equal(c.binding('EMAIL').type, 'send_email');
    assert.equal(c.binding('ASSETS').type, 'assets');
    assert.equal(c.binding('REQUEST_LIMITER').type, 'ratelimit');
    assert.equal(c.binding('APP_ENV').text, 'production');
    assert.equal(c.binding('LOGINFLARE_BUILD_ID').text, result.build);
    assert.equal(c.binding('LOGINFLARE_INSTANCE_ID').text, JSON.parse(c.material).instanceId);
    assert.equal(c.uploads.length, 2);
    assert.equal(c.code.main_module, 'index.js');
    assert.equal(c.schedules[0].cron, '*/5 * * * *');
    const row = c.db.prepare('SELECT * FROM lfInstallation').get();
    assert.equal(row.fingerprint, digest(c.material));
    assert.equal(row.adminEmail, input.email);
    assert.equal(c.db.prepare('SELECT stage FROM lfReleaseDeployment').get().stage, 'verified');
    for (const secret of [token, input.email, JSON.parse(c.material).authSecret, c.widgets[0].secret]) {
        assert.ok(!JSON.stringify(c.code).includes(secret));
        assert.ok(!JSON.stringify(result).includes(secret));
    }
    c.writes.length = 0;
    await assert.rejects(preview(c), { code: 'ALREADY_INSTALLED' });
    assert.equal((await preview(c, update)).action, 'verify');
    assert.deepEqual(await run(c, update), result);
    assert.deepEqual(await verify(sample, c.client, update, c.options), result);
    assert.deepEqual(c.writes, []);
});

test('DNS conflicts, foreign Worker names, and missing zone authorization never result in writes', async (t) => {
    const c = fixture(t);
    c.dns.push({ type: 'A', name: input.domain, content: '192.0.2.15' });
    await assert.rejects(preview(c), { code: 'DNS_CONFLICT' });
    await assert.rejects(preview(c, { ...input, domain: 'unknown.example.net' }), { code: 'ZONE' });
    c.worker = { name: worker, tags: ['unrelated'] };
    await assert.rejects(preview(c), { code: 'WORKER_CONFLICT' });
    await assert.rejects(preview(c, update), { code: 'WORKER_CONFLICT' });
    assert.deepEqual(c.writes, []);
});

test('a pending email domain resumes with the same instance and does not duplicate DNS, storage or migrations', async (t) => {
    const c = fixture(t);
    c.enabled = false;
    c.dns.push({ type: 'TXT', name: 'dkim._domainkey.notify.example.com', content: '"unrelated"' });
    await assert.rejects(run(c), { code: 'DNS_CONFLICT' });
    assert.equal(count(c, '/dns_records'), 0);
    c.dns.length = 0;
    await assert.rejects(run(c), { code: 'EMAIL_PENDING' });
    const report = await preview(c);
    assert.equal(report.action, 'resume');
    assert.deepEqual(report.migrations, []);
    await assert.rejects(preview(c, { ...input, email: 'other@example.com' }), { code: 'WORKER_CONFLICT' });
    await assert.rejects(preview(c, input, next), { code: 'UNFINISHED' });
    c.enabled = true;
    await run(c, input, sample, report.proof);
    assert.equal(count(c, '/workers/workers'), 1);
    assert.equal(count(c, '/d1/database'), 1);
    assert.equal(count(c, '/r2/buckets'), 2);
    assert.equal(count(c, '/dns_records'), 3);
});

test('mail conflicts and changes to planned DNS are detected before creating any resources', async (t) => {
    const c = fixture(t);
    for (const code of ['mx.foreign', 'dkim.conflict', 'spf.multiple', 'dmarc.incompatible', 'domainkey.delegated',
        'sending_subdomain.conflict', 'unknown']) {
        c.mailIssues = [{ code }];
        await assert.rejects(preview(c), { code: 'DNS_CONFLICT' });
    }
    c.mailIssues = [{ code: 'spf.missing', missing: c.records[1] }, { code: 'mx.missing', missing: c.records[0] }];
    const first = await preview(c);
    assert.equal(first.sendingDomain, 'notify.example.com');
    assert.deepEqual(first.missingDns, ['mx', 'spf']);
    c.mailIssues.reverse();
    assert.equal((await preview(c)).proof, first.proof);
    c.records[0].priority++;
    await assert.rejects(run(c, input, sample, first.proof), { code: 'STALE' });
    c.mailIssues = [];
    await assert.rejects(run(c, input, sample, first.proof), { code: 'STALE' });
    assert.deepEqual(c.writes, []);
});

test('a new missing record or changed value after confirmation stops the entire DNS batch', async (t) => {
    const c = fixture(t);
    c.mailIssues = [{ code: 'mx.missing', missing: c.records[0] }, { code: 'spf.missing', missing: c.records[1] }];
    await assert.rejects(run(c), { code: 'STALE' });
    assert.equal(count(c, '/dns_records'), 0);
    c.mailIssues = undefined;
    c.options.progress = (stage) => {
        if (stage === 'mail') c.records[2].content = 'v=DKIM1; p=changed';
    };
    await assert.rejects(run(c), { code: 'STALE' });
    assert.equal(count(c, '/dns_records'), 0);
    c.options.progress = undefined;
    await run(c);
    assert.equal(count(c, '/dns_records'), 3);
});

test('losing the private PUT response does not regenerate authentication material', async (t) => {
    const c = fixture(t);
    c.enabled = false;
    await assert.rejects(run(c), { code: 'EMAIL_PENDING' });
    const plan = await preview(c);
    c.enabled = true;
    c.drop = 'PUT /r2/buckets/' + plan.privateBucket + '/objects/installation.json';
    await assert.rejects(run(c), { code: 'API' });
    const original = c.material;
    assert.ok(original);
    await run(c);
    assert.equal(c.material, original);
    assert.equal(count(c, '/objects/installation.json'), 1);
    assert.equal(count(c, '/challenges/widgets'), 1);
});

test('a timed-out promotion keeps its lease, then finishes the active build without uploading or publishing twice', async (t) => {
    const c = fixture(t);
    c.drop = 'POST /workers/workers/' + '3'.repeat(32) + '/versions';
    await assert.rejects(run(c), { code: 'API' });
    const build = c.binding('LOGINFLARE_BUILD_ID').text;
    await assert.rejects(preview(c), { code: 'LOCKED' });
    c.db.exec('UPDATE lfReleaseLock SET expiresAt = 0');
    assert.equal((await preview(c)).stage, 'publishing');
    const result = await run(c);
    assert.equal(result.build, build);
    assert.equal(count(c, '/versions'), 1);
    assert.equal(count(c, '/assets-upload-session'), 1);
    assert.equal(c.domains.length, 1);
});

test('delayed deployment visibility retries reads only, and deployment field order does not invalidate the plan', async (t) => {
    const c = fixture(t);
    const delays = [];
    c.publish = () => { c.worker.deployed_on = null; };
    c.options.pause = async (ms) => {
        if (!c.code) return; // DNS propagation occurs before the first upload.
        delays.push(ms);
        if (delays.length === 2) c.worker.deployed_on = new Date().toISOString();
    };
    await run(c);
    assert.deepEqual(delays, [1000, 2000]);
    assert.equal(count(c, '/versions'), 1);
    c.publish = undefined;
    const report = await preview(c, update, next);
    const query = c.query;
    c.query = (batch) => {
        const result = query(batch);
        if (batch[0].sql.includes('FROM lfReleaseDeployment')) {
            result[0].results = result[0].results.map((row) => Object.fromEntries(Object.entries(row).reverse()));
        }
        return result;
    };
    await run(c, update, next, report.proof);
    assert.equal(count(c, '/versions'), 2);
});

test('an unseen accepted version stops before attaching the hostname and resumes without publishing twice', async (t) => {
    const c = fixture(t);
    c.publish = () => { c.worker.deployed_on = null; };
    let attempts = 0;
    c.options.pause = async () => { if (c.code) attempts++; };
    await assert.rejects(run(c), { code: 'NOT_ACTIVE' });
    assert.equal(attempts, 5);
    assert.equal(c.domains.length, 0);
    assert.equal(c.schedules.length, 0);
    c.worker.deployed_on = new Date().toISOString();
    await run(c);
    assert.equal(count(c, '/versions'), 1);
    assert.equal(c.domains.length, 1);
});

test('unconfirmed readiness resumes checks only and detects drift, split traffic or missing triggers', async (t) => {
    const c = fixture(t);
    c.ready = false;
    await assert.rejects(run(c), { code: 'HEALTH' });
    c.ready = true;
    assert.equal((await preview(c, update)).action, 'resume');
    await run(c, update);
    assert.equal(count(c, '/versions'), 1);
    assert.equal(count(c, '/schedules'), 1);
    c.writes.length = 0;
    c.schedules.length = 0;
    await assert.rejects(verify(sample, c.client, update, c.options), { code: 'SCHEDULE' });
    c.versions[0].percentage = 50;
    await assert.rejects(preview(c, update), { code: 'SPLIT' });
    c.versions[0].percentage = 100;
    c.binding('LOGINFLARE_BUILD_ID').text = 'different';
    await assert.rejects(preview(c, update), { code: 'DRIFT' });
    c.binding('PRIVATE').bucket_name = 'different';
    await assert.rejects(preview(c, update), { code: 'BINDINGS' });
    assert.deepEqual(c.writes, []);
});

test('online revision keeps the claimed instance and storage, validates version ordering and immutable migration history', async (t) => {
    const c = fixture(t);
    await run(c);
    c.db.exec('UPDATE lfInstallation SET completedAt = 123456');
    const before = c.db.prepare('SELECT * FROM lfInstallation').get();
    const index = String(parseInt(next.bundle.migrations.at(-1).name, 10) + 1).padStart(4, '0');
    const migration = { name: `${index}_probe.sql`, hash: digest('probe'), statements: ['CREATE TABLE probe (id INTEGER PRIMARY KEY)'] };
    const pkg = { ...next, bundle: { ...next.bundle, migrations: [...next.bundle.migrations, migration] } };
    await assert.rejects(preview(c, update, pkg), { code: 'PREFLIGHT' });
    pkg.online = { ...next.online, [migration.name]: migration.hash };
    const report = await preview(c, update, pkg);
    assert.equal(report.action, 'update');
    assert.deepEqual(report.migrations, [migration.name]);
    const result = await run(c, update, pkg, report.proof);
    assert.equal(result.completed, true);
    assert.equal(result.url, origin + '/');
    assert.deepEqual(c.db.prepare('SELECT * FROM lfInstallation').get(), before);
    assert.equal(c.db.prepare('SELECT count(*) AS n FROM probe').get().n, 0);
    assert.equal(count(c, '/objects/installation.json'), 1);
    await assert.rejects(preview(c, update, { ...pkg, version: sample.version }), { code: 'DOWNGRADE' });
    await assert.rejects(preview(c, update, { ...pkg, digest: sample.digest }), { code: 'REVISION' });
    c.db.exec("UPDATE lfReleaseMigration SET digest = 'altered'");
    await assert.rejects(preview(c, update, pkg), { code: 'PREFLIGHT' });
});

test('public, missing or altered private storage is rejected before writing', async (t) => {
    const c = fixture(t);
    await run(c);
    c.writes.length = 0;
    const name = c.binding('PRIVATE').bucket_name;
    const bucket = c.buckets.get(name);
    bucket.enabled = true;
    await assert.rejects(preview(c, update, next), { code: 'BUCKET_PUBLIC' });
    bucket.enabled = false;
    c.material = 'different';
    await assert.rejects(preview(c, update, next), { code: 'KEYS' });
    c.buckets.delete(name);
    await assert.rejects(preview(c, update, next), { code: 'BUCKET_MISSING' });
    assert.deepEqual(c.writes, []);
});

test('a changed administrator mailbox is rejected before verifying or updating an installation', async (t) => {
    const c = fixture(t);
    await run(c);
    c.writes.length = 0;
    c.db.prepare('UPDATE lfInstallation SET adminEmail = ?').run('changed@example.com');
    await assert.rejects(verify(sample, c.client, update, c.options), { code: 'IDENTITY' });
    await assert.rejects(preview(c, update, next), { code: 'IDENTITY' });
    assert.deepEqual(c.writes, []);
});

test('invalid identifiers and hostnames are rejected before API access', () => {
    assert.deepEqual(readTarget(update), { account, name: worker, media: undefined });
    for (const fields of [{ account: 'wrong' }, { worker: '../other' }, { worker: account }, { worker: 'a'.repeat(43) },
        { domain: '127.0.0.1' }, { domain: 'https://login.example.com' }, { domain: 'a.workers.dev' },
        { email: 'a..b@example.com' }, { email: 'a@b@example.com' }, { email: '' }, { token }, { media: 'https://example.com' }]) {
        assert.throws(() => readTarget({ ...input, ...fields }));
    }
});

test('updates preserve media settings and avoid scanning avatar records unless delivery changes', async (t) => {
    const c = fixture(t);
    await run(c);
    c.db.exec('UPDATE lfInstallation SET completedAt = 123456');
    const queries = [], execute = c.query;
    c.query = (batch) => {
        queries.push(...batch.map(({ sql }) => sql));
        return execute(batch);
    };
    const media = 'https://images.example.com';
    const bucket = c.buckets.get(c.binding('AVATARS').bucket_name);
    bucket.domains.push({ domain: 'images.example.com', enabled: true, status: { ownership: 'active', ssl: 'active' } });
    const request = c.options.request;
    c.options.request = (url, options) => {
        if (new URL(url).origin !== media) return request(url, options);
        assert.equal(options.method, 'HEAD');
        return new Response(null, { status: 404, headers: {
            'Content-Security-Policy': "default-src 'none'; sandbox; frame-ancestors 'none'; script-src 'none'",
            'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Content-Type-Options': 'nosniff',
        } });
    };
    assert.equal((await preview(c, { ...update, media })).action, 'configure');
    await run(c, { ...update, media });
    assert.equal(c.binding('PUBLIC_ASSETS_URL').text, media);
    assert.ok(queries.some((sql) => sql.includes('FROM "userAvatar"')));
    queries.length = 0;
    await run(c, update, next);
    assert.equal(c.binding('PUBLIC_ASSETS_URL').text, media);
    assert.ok(!queries.some((sql) => sql.includes('FROM "userAvatar"')));
    bucket.domains = [];
    await run(c, { ...update, media: '' }, next);
    assert.equal(c.binding('PUBLIC_ASSETS_URL').text, '');
    assert.ok(queries.some((sql) => sql.includes('FROM "userAvatar"')));
});

test('a changed active deployment or database between review and confirmation invalidates approval', async (t) => {
    const c = fixture(t);
    await run(c);
    const report = await preview(c, update, next);
    c.writes.length = 0;
    c.code.id = c.versions[0].version_id = 'e'.repeat(32);
    await assert.rejects(run(c, update, next, report.proof), { code: 'STALE' });
    assert.deepEqual(c.writes, []);
    const current = await preview(c, update, next);
    const execute = c.query;
    c.query = (batch) => {
        if (batch[0].sql.startsWith('INSERT INTO lfReleaseLock')) {
            c.db.exec('UPDATE lfReleaseDeployment SET updatedAt = updatedAt + 1');
        }
        return execute(batch);
    };
    await assert.rejects(run(c, update, next, current.proof), { code: 'STALE' });
    assert.equal(count(c, '/versions'), 0);
    assert.equal(c.db.prepare('SELECT count(*) AS n FROM lfReleaseLock').get().n, 0);
});

test('a lost Worker or D1 creation response is reconciled without another create call', async (t) => {
    const c = fixture(t);
    c.drop = 'POST /workers/workers';
    await assert.rejects(run(c), { code: 'API' });
    assert.equal((await preview(c)).action, 'resume');
    c.drop = 'POST /d1/database';
    await assert.rejects(run(c), { code: 'API' });
    assert.equal((await preview(c)).action, 'resume');
    await run(c);
    assert.equal(count(c, '/workers/workers'), 1);
    assert.equal(count(c, '/d1/database'), 1);
});

test('essential bindings and the production environment must be intact before update or verification', async (t) => {
    const c = fixture(t);
    await run(c);
    c.writes.length = 0;
    for (const name of ['EMAIL', 'ASSETS', 'REQUEST_LIMITER', 'APP_ENV']) {
        const binding = c.binding(name);
        const type = binding.type;
        binding.type = 'invalid';
        await assert.rejects(preview(c, update, next), { code: 'BINDINGS' });
        binding.type = type;
    }
    c.code.bindings.push({ ...c.binding('EMAIL') });
    await assert.rejects(verify(sample, c.client, update, c.options), { code: 'BINDINGS' });
    assert.deepEqual(c.writes, []);
});
