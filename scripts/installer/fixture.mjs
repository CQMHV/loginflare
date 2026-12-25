// In-process Cloudflare API for local integration tests. Unknown calls are test failures.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { loadRelease } from '../release-manifest.mjs';
import { cloudflare } from './cloudflare.mjs';
import { digest } from './payload.mjs';

const { manifest, bundle, online } = loadRelease(process.cwd());
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
export const sample = {
    version: manifest.version, commit: '1'.repeat(40), digest: digest('fixture'), bundle, online,
    config: JSON.parse(read('wrangler.build.jsonc')),
    modules: [{ path: 'index.js', body: Buffer.from('export default {};').toString('base64') }],
    assets: ['index.html', 'other.txt'].map((path) => ({ path, type: 'text/plain', body: Buffer.from(path).toString('base64') })),
    ui: Object.fromEntries(['index.html', 'installer.css', 'installer.js', 'favicon.svg'].map((file) =>
        [file, read(file === 'favicon.svg' ? '../../public/favicon.svg' : 'ui/' + file)])),
};
sample.config.assets._headers = read('../../public/_headers');

export const account = '1'.repeat(32);
export const zone = '2'.repeat(32);
export const worker = 'qa-login';
export const origin = 'https://login.example.com';
export const update = { account, worker };
export const input = { ...update, domain: 'login.example.com', email: 'admin@example.com' };
export const token = 'only-for-local-qa';
const ok = (result) => Response.json({ result, success: true });
const absent = () => new Response(null, { status: 404 });

export function fixture(t) {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys=ON');
    t.after(() => db.close());
    function sqlite(batch) {
        db.exec('BEGIN');
        try {
            const results = batch.map(({ sql, params }) => ({ success: true, results: db.prepare(sql).all(...params) }));
            db.exec('COMMIT');
            return results;
        } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    const cloud = {
        db, query: sqlite, uploads: [], calls: [], writes: [], buckets: new Map(), dns: [], widgets: [],
        domains: [], schedules: [], versions: [], errors: [], enabled: true, ready: true,
        records: [
            { type: 'MX', name: 'notify.example.com', content: 'mail.cloudflare.test', priority: 10 },
            { type: 'TXT', name: 'notify.example.com', content: 'v=spf1 include:example.com ~all' },
            { type: 'TXT', name: 'dkim._domainkey.notify.example.com', content: 'v=DKIM1; p=fixture' },
        ],
    };
    t.after(() => { if (cloud.errors.length) throw cloud.errors[0]; });
    const accountPath = '/accounts/' + account;
    const mail = '/zones/' + zone + '/email/sending/subdomains';
    const dns = '/zones/' + zone + '/dns_records';
    const workerId = '3'.repeat(32);
    const scripts = '/workers/scripts/' + worker;
    async function route(method, path, body, params) {
        if (path === '/workers/workers/' + worker && method === 'GET') return cloud.worker ? ok(cloud.worker) : absent();
        if (path === '/workers/workers' && method === 'POST') {
            assert.equal(cloud.worker, undefined);
            assert.equal(body.name, worker);
            assert.deepEqual(body.subdomain, { enabled: false, previews_enabled: false });
            cloud.worker = { ...body, id: workerId, deployed_on: null };
            return ok(cloud.worker);
        }
        if (path === '/zones' && method === 'GET') {
            assert.equal(params.get('account.id'), account);
            return ok(params.get('name') === 'example.com'
                ? [{ id: zone, name: 'example.com', account: { id: account }, status: 'active' }] : []);
        }
        if (path === '/workers/domains' && method === 'GET') return ok(cloud.domains);
        if (path === '/workers/domains' && method === 'PUT') {
            assert.equal(body.zone_id, zone);
            assert.equal(body.hostname, input.domain);
            cloud.domains.push(body);
            return ok(body);
        }
        if (path === dns && method === 'GET') return ok(cloud.dns.filter((item) => item.name === params.get('name')));
        if (path === dns && method === 'POST') { cloud.dns.push(body); return ok(body); }
        if (path === mail + '/preview' && method === 'POST') {
            assert.deepEqual(body, { name: 'notify.example.com' });
            const errors = cloud.mailIssues ?? cloud.records.map((missing, index) =>
                ({ code: ['mx.missing', 'spf.missing', 'dkim.missing'][index], missing }));
            return ok({ errors, records: cloud.records });
        }
        if (path === mail && method === 'GET') return ok(cloud.subdomain ? [{ ...cloud.subdomain, enabled: cloud.enabled }] : []);
        if (path === mail && method === 'POST') {
            assert.equal(body.name, 'notify.example.com');
            cloud.subdomain = { ...body, tag: '4'.repeat(32), enabled: false };
            return ok(cloud.subdomain);
        }
        if (path === mail + '/' + cloud.subdomain?.tag + '/dns' && method === 'GET') return ok(cloud.records);
        if (path === '/d1/database' && method === 'POST') {
            assert.equal(cloud.database, undefined);
            cloud.database = { name: body.name, uuid: randomUUID() };
            return ok(cloud.database);
        }
        if (path === '/d1/database' && method === 'GET') return ok(cloud.database ? [cloud.database] : []);
        if (path === `/d1/database/${cloud.database?.uuid}/query` && method === 'POST') {
            assert.ok(body.batch.length);
            return ok(await cloud.query(body.batch));
        }
        if (path === '/r2/buckets' && method === 'POST') {
            assert.equal(cloud.buckets.has(body.name), false);
            assert.ok(body.name.length <= 63);
            cloud.buckets.set(body.name, { name: body.name, enabled: false, domains: [] });
            return ok({ name: body.name });
        }
        if (path.startsWith('/r2/buckets/')) {
            const [, , , name, ...rest] = path.split('/');
            const bucket = cloud.buckets.get(name);
            if (!bucket) return absent();
            if (!rest.length && method === 'GET') return ok({ name });
            if (rest.join('/') === 'domains/managed') return ok({ enabled: bucket.enabled });
            if (rest.join('/') === 'domains/custom') return ok({ domains: bucket.domains });
            if (rest.join('/') === 'objects/installation.json') {
                assert.match(name, /-keys-/);
                if (method === 'GET') return cloud.material ? new Response(cloud.material) : absent();
                if (method === 'PUT') {
                    assert.equal(cloud.material, undefined);
                    cloud.material = body;
                    return ok({ key: 'installation.json' });
                }
            }
        }
        if (path === '/challenges/widgets' && method === 'GET') return ok(cloud.widgets);
        if (path === '/challenges/widgets' && method === 'POST') {
            const widget = { ...body, sitekey: '0x4AAAAAAAAAAA1234567890', secret: 'turnstile-fixture-secret-1234567890' };
            cloud.widgets.push(widget);
            return ok(widget);
        }
        if (path === '/challenges/widgets/' + cloud.widgets[0]?.sitekey) return ok(cloud.widgets[0]);
        if (path === scripts + '/assets-upload-session' && method === 'POST') {
            const hashes = Array.from(new Set(Object.values(body.manifest).map(({ hash }) => hash)));
            cloud.manifest = body.manifest;
            cloud.parts = [hashes.slice(0, 1), hashes.slice(1)].filter((items) => items.length);
            cloud.uploads = [];
            return ok({ jwt: 'asset-upload', buckets: cloud.parts });
        }
        if (path === '/workers/assets/upload' && method === 'POST') {
            assert.equal(params.get('base64'), 'true');
            assert.deepEqual([...body.keys()], cloud.parts[cloud.uploads.length]);
            cloud.uploads.push(body);
            return ok(cloud.uploads.length === cloud.parts.length ? { jwt: 'completed' } : {});
        }
        if (path === `/workers/workers/${workerId}/versions` && method === 'POST') {
            assert.equal(params.get('deploy'), 'true');
            assert.equal(body.assets.jwt, 'completed');
            assert.ok(!JSON.stringify(body).includes(token));
            cloud.code = { ...body, id: randomUUID() };
            cloud.worker.deployed_on = new Date().toISOString();
            cloud.versions = [{ percentage: 100, version_id: cloud.code.id }];
            if (cloud.publish) await cloud.publish(cloud.code);
            return ok({ id: cloud.code.id });
        }
        if (path === scripts + '/deployments' && method === 'GET') return ok({ deployments: [{ versions: cloud.versions }] });
        if (path === `/workers/workers/${workerId}/versions/${cloud.code?.id}` && method === 'GET') return ok(cloud.code);
        if (path === scripts + '/schedules' && ['GET', 'PUT'].includes(method)) {
            if (method === 'PUT') cloud.schedules = body;
            return ok({ schedules: cloud.schedules });
        }
        throw new Error('Unexpected API call ' + method + ' ' + path);
    }
    cloud.transport = async (url, options) => {
        try {
            const location = new URL(url);
            assert.equal(location.origin, 'https://api.cloudflare.com');
            assert.ok(location.pathname.startsWith('/client/v4/'));
            const resource = location.pathname.slice('/client/v4'.length);
            assert.ok(resource.startsWith('/zones') || resource.startsWith(accountPath + '/'));
            const path = resource.startsWith(accountPath) ? resource.slice(accountPath.length) : resource;
            const { method } = options;
            assert.equal(options.redirect, 'error');
            assert.equal(options.headers.Authorization, 'Bearer ' + (path === '/workers/assets/upload' ? 'asset-upload' : token));
            const body = options.headers['Content-Type'] === 'application/json' ? JSON.parse(options.body) : options.body;
            const call = method + ' ' + path;
            cloud.calls.push(call);
            if (method !== 'GET' && call !== 'POST ' + mail + '/preview'
                && (!path.endsWith('/query') || body.batch.some(({ sql }) => !/^(SELECT|PRAGMA)\b/.test(sql)))) {
                cloud.writes.push(call);
            }
            const response = await route(method, path, body, location.searchParams);
            if (cloud.drop === call) { cloud.drop = undefined; return new Response('lost response', { status: 502 }); }
            return response;
        } catch (error) { cloud.errors.push(error); throw error; }
    };
    cloud.client = cloudflare(token, account, cloud.transport);
    cloud.binding = (name) => cloud.code.bindings.find((item) => item.name === name);
    cloud.options = {
        pause: async () => {},
        request: async (url, options) => {
            const location = new URL(url);
            assert.equal(location.origin, origin);
            assert.equal(options.redirect, 'error');
            if (location.pathname === '/api/setup/status') return Response.json({ canonical: true, publicUrl: origin });
            const headers = { 'X-Loginflare-Build': cloud.ready ? cloud.binding('LOGINFLARE_BUILD_ID').text : 'old' };
            return Response.json({ status: location.pathname === '/api/health' ? 'ok' : 'ready' }, { headers });
        },
    };
    return cloud;
}
