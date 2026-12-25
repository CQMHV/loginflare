import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudflare } from './cloudflare.mjs';
import { diagnostic } from './manage.mjs';
import { uploadAssets } from './worker.mjs';
import { account, token, worker, sample } from './fixture.mjs';

test('Cloudflare pagination keeps resource filters and stops on inconsistent or truncated data', async () => {
    const pages = [];
    const path = '/zones/' + 'a'.repeat(32) + '/dns_records?name=login.example.com';
    const client = cloudflare(token, account, async (url, options) => {
        const params = new URL(url).searchParams;
        const page = Number(params.get('page'));
        pages.push(page);
        assert.equal(params.get('name'), 'login.example.com');
        assert.equal(options.redirect, 'error');
        return Response.json({ success: true, result: [{ page }], result_info: { page, total_pages: 2, total_count: 2 } });
    });
    assert.deepEqual(await client.list(path), [{ page: 1 }, { page: 2 }]);
    assert.deepEqual(pages, [1, 2]);
    for (const info of [{ page: 3 }, { total_count: 2, total_pages: 1 }]) {
        const invalid = cloudflare(token, account, () => Response.json({ success: true, result: [{}], result_info: info }));
        await assert.rejects(invalid.list(path), { code: 'INCOMPLETE' });
    }
});

test('unexpected API responses, excessive bodies and transport failures never expose credentials or provider content', async () => {
    const message = 'do not echo ' + token;
    const cases = [
        [() => { throw new Error(message); }, 'NETWORK'],
        [() => new Response(message, { status: 401 }), 'PERMISSION'],
        [() => new Response(message, { status: 429 }), 'LIMIT'],
        [() => Response.json({ success: false, errors: [message] }), 'INVALID_RESPONSE'],
        [() => new Response(message.repeat(1000)), 'INVALID_RESPONSE', { object: true }],
    ];
    for (const [transport, code, options] of cases) {
        const client = cloudflare(token, account, transport);
        await assert.rejects(client.api('/test', options), (error) => {
            assert.equal(error.code, code);
            assert.equal(JSON.stringify(diagnostic(error)).includes(token), false);
            return true;
        });
    }
    const client = cloudflare(token, account, () => new Response(null, { status: 404 }));
    assert.equal(await client.api('/test', { optional: true }), null);
    await assert.rejects(client.api('/test'), { code: 'API' });
    for (const path of ['https://other.example', '/accounts/' + '9'.repeat(32) + '/workers', '/zones/../accounts']) {
        await assert.rejects(client.request(path), { code: 'API_PATH' });
    }
    assert.throws(() => cloudflare('injected\nheader', account), { code: 'TOKEN' });
});

test('D1 requires success and a result for every statement, even for a partial 200 response', async () => {
    const batch = [{ sql: 'SELECT ?', params: [1] }, { sql: 'SELECT ?', params: [2] }];
    const ok = { success: true, results: [] };
    for (const result of [[ok], [ok, { success: false, results: [] }], [ok, { success: true }]]) {
        const client = cloudflare(token, account, (_url, init) => {
            assert.deepEqual(JSON.parse(init.body).batch[0].params, ['1']);
            return Response.json({ success: true, result });
        });
        await assert.rejects(client.database('id')(batch), { code: 'DATABASE' });
    }
});

test('asset deduplication, unknown upload requests and missing completion tokens', async () => {
    const cached = await uploadAssets(async () => ({ jwt: 'cached', buckets: [] }), worker, sample.assets);
    assert.equal(cached, 'cached');
    await assert.rejects(uploadAssets(async () => ({ jwt: 'upload', buckets: [['unrecognized']] }), worker, sample.assets), { code: 'ASSETS' });
    const partial = async (path, { body }) => path.endsWith('assets-upload-session')
        ? { jwt: 'upload', buckets: [[Object.values(body.manifest)[0].hash]] } : {};
    await assert.rejects(uploadAssets(partial, worker, sample.assets), { code: 'ASSETS' });
});
