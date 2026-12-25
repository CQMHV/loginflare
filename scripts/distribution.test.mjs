import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';
import { artifact } from './artifacts.mjs';
import { collectRelease } from './pack-release.mjs';
import { fixture, input, origin, update } from './installer/fixture.mjs';
import { apply, plan, verify } from './installer/manage.mjs';
import { summary, unpack } from './installer/payload.mjs';

const info = artifact();
const bytes = gzipSync(JSON.stringify(collectRelease(info.commit)), { level: 9 });
const data = unpack(bytes.toString('base64'), info.payload);

test('production font faces use same-origin WOFF2 files included in the installer', () => {
    const fonts = new Set(data.assets.filter((item) => item.type === 'font/woff2' && item.body).map((item) => '/' + item.path));
    let faces = 0;
    for (const asset of data.assets.filter((item) => item.path.endsWith('.css'))) {
        const css = Buffer.from(asset.body, 'base64').toString('utf8');
        for (const [face] of css.matchAll(/@font-face\s*\{[^}]*\}/gi)) {
            faces++;
            const sources = Array.from(face.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi), (match) => match[1]);
            assert.ok(sources.length, `Missing font source in ${asset.path}.`);
            for (const path of sources) {
                assert.ok(fonts.has(path), `Unbundled or CSP-blocked font in ${asset.path}: ${path.slice(0, 48)}`);
            }
        }
    }
    assert.ok(faces, 'Expected self-hosted fonts in production styles.');
});

function directory(t, dispose) {
    const dir = mkdtempSync(join(tmpdir(), 'lf-'));
    t.after(async () => {
        await dispose?.();
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    return dir;
}

test('the portable download runs outside the checkout with no packages, account, or credentials', { timeout: 30_000 }, async (t) => {
    const cwd = directory(t);
    const file = join(cwd, info.file);
    copyFileSync(join(info.folder, info.file), file);
    const env = { SystemRoot: process.env.SystemRoot, TMP: cwd, TEMP: cwd, HOME: cwd };
    const cli = (...args) => spawnSync(process.execPath, [file, ...args], { cwd, env, encoding: 'utf8', timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
    const details = cli('info');
    assert.equal(details.status, 0, details.stderr);
    assert.deepEqual(JSON.parse(details.stdout), summary(data));
    assert.match(cli('licenses').stdout, /Apache License/);
    const denied = cli('plan', '--account', input.account, '--worker', input.worker);
    assert.notEqual(denied.status, 0);
    assert.equal(JSON.parse(denied.stderr).code, 'TOKEN');
    const child = spawn(process.execPath, [file, '--no-open'], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] });
    const finished = once(child, 'exit');
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const output = createInterface({ input: child.stdout });
    for await (const line of output) {
        if (!line.startsWith('http://')) continue;
        const url = new URL(line);
        assert.equal(url.hostname, '127.0.0.1');
        assert.equal(await (await fetch(url)).text(), data.ui['index.html']);
        const headers = { Origin: url.origin, 'X-Loginflare-Session': url.hash.slice(1), 'Content-Type': 'application/json' };
        const post = (name) => fetch(url.origin + '/api/' + name, { headers, method: 'POST', body: '{}' });
        assert.equal((await (await post('info')).json()).digest, info.payload);
        assert.equal((await post('close')).status, 200);
        assert.equal((await finished)[0], 0);
        const source = readFileSync(file, 'utf8');
        writeFileSync(file, source.replace(info.payload, '0'.repeat(64)));
        const damaged = cli('info');
        assert.notEqual(damaged.status, 0);
        assert.equal(JSON.parse(damaged.stderr).code, 'PACKAGE_INVALID');
        return;
    }
    assert.fail('Installer did not open a local session.');
});

test('published production modules boot on D1 and R2, issue one invitation and create the first administrator', { timeout: 90_000 }, async (t) => {
    let mf;
    const cwd = directory(t, () => mf?.dispose());
    const require = createRequire(import.meta.url);
    const { Miniflare, Response, convertV4MiniflareOptions } = createRequire(require.resolve('wrangler/package.json'))('miniflare');
    const c = fixture(t);
    const options = (worker) => {
        const result = convertV4MiniflareOptions({
            host: '127.0.0.1', port: 0, compatibilityDate: data.config.compatibility_date,
            compatibilityFlags: data.config.compatibility_flags,
            d1Databases: { DB: 'test-db' }, r2Buckets: { AVATARS: 'test-media', PRIVATE: 'test-private' },
            outboundService: () => new Response(null, { status: 403 }), ...worker,
        });
        result.resourcePersistencePath = cwd;
        result.telemetry = { enabled: false };
        return result;
    };
    mf = new Miniflare(options({ modules: true, script: 'export default { fetch() { return new Response(null, { status: 503 }); } }' }));
    await mf.ready;
    let { DB } = await mf.getBindings();
    c.query = async (batch) => DB.batch(batch.map(({ sql, params }) => DB.prepare(sql).bind(...params)));
    const inbox = [];
    c.publish = async (version) => {
        const { namespace_id, simple } = c.binding('REQUEST_LIMITER');
        const root = resolve('work/distribution/loginflare');
        const modules = version.modules.filter((item) => item.content_type === 'application/javascript+module').map((item) => ({
            type: 'ESModule', path: join(root, item.name), contents: Buffer.from(item.content_base64, 'base64').toString(),
        }));
        // Only replace delivery to the external mail provider. The actual Worker generates the invitation.
        const bridge = `import worker from './index.js';
            export default { fetch(request, env, ctx) {
                const EMAIL = { send: (mail) => env.INBOX.fetch('https://local.invalid', {
                    method: 'POST', body: JSON.stringify(mail)
                }).then(response => response.json()) };
                return worker.fetch(request, { ...env, EMAIL }, ctx);
            } };`;
        await mf.setOptions(options({
            modulesRoot: root, modules: [{ path: join(root, 'test.mjs'), type: 'ESModule', contents: bridge }, ...modules],
            bindings: Object.fromEntries(version.bindings.filter(({ type }) => type === 'plain_text').map(({ name, text }) => [name, text])),
            ratelimits: { REQUEST_LIMITER: { namespace_id, simple } },
            assets: { directory: resolve('work/distribution/client'), binding: 'ASSETS', run_worker_first: version.assets.config.run_worker_first,
                routerConfig: { has_user_worker: true }, assetConfig: { not_found_handling: version.assets.config.not_found_handling } },
            serviceBindings: {
                async INBOX(request) { inbox.push(await request.json()); return Response.json({ messageId: 'local' }); },
            },
        }));
        const resources = await mf.getBindings();
        DB = resources.DB;
        await resources.PRIVATE.put('installation.json', c.material);
    };
    const send = (path, body) => mf.dispatchFetch(origin + path, { redirect: 'manual', ...(body ? {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {}) });
    c.options.request = (url) => send(new URL(url).pathname);
    const preview = await plan(data, c.client, input, c.options);
    const result = await apply(data, c.client, input, preview.proof, c.options).catch((error) => { throw c.errors[0] ?? error; });
    assert.equal(result.url, origin + '/setup');
    assert.equal(Object.keys(c.manifest).length, data.assets.length);
    const page = await send('/setup');
    assert.match(await page.text(), /<script[^>]+src="\/assets\//);
    assert.equal((await send('/api/readiness')).status, 503);
    assert.equal((await send('/api/setup/invite', { locale: 'zh-CN' })).status, 202);
    assert.equal(inbox.length, 1);
    const token = inbox[0].text.match(/#([0-9a-f]{64})/)?.[1];
    assert.ok(token);
    const claim = { token, username: 'qa_admin', password: 'local-qa-only', locale: 'zh-CN' };
    assert.equal((await send('/api/setup/claim', claim)).status, 200);
    assert.equal((await send('/api/setup/claim', claim)).status, 404);
    const admin = await DB.prepare('SELECT * FROM user').first();
    assert.equal(admin.role, 'admin');
    assert.equal(admin.email, input.email);
    assert.equal((await send('/api/readiness')).status, 200);
    assert.equal((await verify(data, c.client, update, c.options)).completed, true);
});
