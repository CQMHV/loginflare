import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as http } from 'node:http';
import { parse } from './cli.mjs';
import { serve } from './server.mjs';
import { account, fixture, input, origin, sample, token, worker } from './fixture.mjs';

async function open(t, options) {
    const c = fixture(t);
    const { server, url } = await serve(sample, { ...c.options, transport: c.transport, ...options });
    t.after(() => { server.close(); server.closeAllConnections(); });
    const location = new URL(url);
    const headers = { Origin: location.origin, 'Content-Type': 'application/json', 'X-Loginflare-Session': location.hash.slice(1) };
    const post = (name, body, extra) => fetch(location.origin + '/api/' + name, {
        method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body ?? {}),
    });
    return { c, post, location, server };
}

test('local installer binds only loopback, rejects other origins, hostnames, content types and sessions', async (t) => {
    const { location, post, c, server } = await open(t);
    assert.equal(server.address().address, '127.0.0.1');
    const page = await fetch(location);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.ok(!(await page.text()).includes(location.hash.slice(1)));
    assert.equal((await fetch(location.origin + '/api/info')).status, 403);
    assert.equal((await fetch(location.origin + '/secret')).status, 403);
    assert.equal((await post('info')).status, 200);
    for (const override of [{ Origin: 'null' }, { Origin: 'https://other.example.com' },
        { 'X-Loginflare-Session': 'untrusted' }, { 'Content-Type': 'text/plain' }]) {
        assert.equal((await post('plan', { input, token }, override)).status, 403);
    }
    const req = http(location.origin, { headers: { Host: 'other.example.com' } });
    req.end();
    const [response] = await once(req, 'response');
    response.resume();
    assert.equal(response.statusCode, 403);
    assert.equal((await post('plan', { input, token: token.repeat(1000) })).status, 400);
    assert.deepEqual(c.calls, []);
});

test('the GUI requires a fresh single-use plan and never returns credentials', async (t) => {
    const { post, c, server } = await open(t);
    const fields = { token, input };
    const apply = (proof) => post('apply', { ...fields, proof });
    assert.equal((await apply('f'.repeat(64))).status, 400);
    const report = await (await post('plan', fields)).json();
    assert.equal(report.action, 'install');
    assert.deepEqual(c.writes, []);
    const result = await (await apply(report.proof)).json();
    assert.equal(result.url, origin + '/setup');
    assert.equal((await apply(report.proof)).status, 400);
    const status = await (await post('info')).json();
    assert.equal(status.busy, false);
    assert.equal(status.stage, 'idle');
    assert.ok(!JSON.stringify({ status, report, result }).includes(token));
    const closed = once(server, 'close');
    assert.equal((await post('close')).status, 200);
    await closed;
});

test('the local session expires and parallel operations cannot race a pending plan', async (t) => {
    let release, started;
    const gate = new Promise((resolve) => { release = resolve; });
    const entered = new Promise((resolve) => { started = resolve; });
    const transport = async () => { started(); await gate; return new Response('untrusted ' + token, { status: 403 }); };
    const { server, post } = await open(t, { transport, idleMs: 150 });
    const request = post('plan', { input, token });
    await entered;
    assert.equal((await (await post('info')).json()).busy, true);
    assert.equal((await post('plan', { input, token })).status, 409);
    assert.equal((await post('close')).status, 409);
    const closed = once(server, 'close');
    release();
    const failure = await (await request).json();
    assert.equal(failure.code, 'PERMISSION');
    assert.ok(!JSON.stringify(failure).includes(token));
    await closed;
});

test('CLI rejects ambiguous options and accepts credentials only from the environment', () => {
    const args = ['--account', account, '--worker', worker];
    assert.equal(parse([]).command, 'open');
    assert.equal(parse(['--no-open']).command, '--no-open');
    assert.equal(parse(['plan', ...args, '--media', 'off']).input.media, '');
    assert.equal(parse(['apply', ...args, '--confirm', 'a'.repeat(64)]).confirm, 'a'.repeat(64));
    for (const invalid of [['plan', ...args, '--worker', worker], ['plan', ...args, '--token', token], ['apply', ...args],
        ['apply', ...args, '--confirm', '--worker'], ['verify', ...args, '--media', 'off'], ['--version', token]]) {
        assert.throws(() => parse(invalid), (error) => !error.message.includes(token));
    }
});
