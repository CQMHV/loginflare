import { env } from 'cloudflare:workers';
import { applyD1Migrations, createExecutionContext, reset, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import app from '../src/server/index';
import { browserRequest } from '../src/server/browser-accounts';
import { requestSource } from '../src/server/request-budget';
import { cookies, harness, origin } from './helpers';
import { observeSql } from './observe-sql';

beforeEach(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); vi.stubGlobal('fetch', async () => Response.json({ success: true })); });
afterEach(async () => { vi.unstubAllGlobals(); await reset(); });

it('rejects a coarse-limit hit before installation, session, or application SQL', async () => {
    const client = harness(), meter = observeSql(env.DB), limit = vi.fn(async () => ({ success: false }));
    const ctx = createExecutionContext();
    const response = await app.fetch(new Request(origin + '/api/readiness'), { ...client.bindings, DB: meter.database, REQUEST_LIMITER: { limit } }, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(429); expect(response.headers.get('Retry-After')).toBe('60'); expect(meter.queries).toHaveLength(0);
    const health = await app.fetch(new Request(origin + '/api/health'), { ...client.bindings, DB: meter.database, REQUEST_LIMITER: { limit } }, ctx);
    expect(health.status).toBe(200); expect(limit).toHaveBeenCalledTimes(1);
    for (const path of ['/api/health', '/assets/logo.svg', '/favicon.svg']) {
        const response = await app.fetch(new Request(origin + path, { method: 'POST' }), { ...client.bindings, APP_ENV: 'staging', DB: meter.database, REQUEST_LIMITER: { limit } }, ctx);
        expect(response.status).toBe(429);
    }
    expect(meter.queries).toHaveLength(0);
});

it('fails closed if the coarse limiter is unavailable', async () => {
    const client = harness(), meter = observeSql(env.DB), ctx = createExecutionContext();
    const response = await app.fetch(new Request(origin + '/api/config'), { ...client.bindings, DB: meter.database, REQUEST_LIMITER: { async limit() { throw new Error('Unavailable'); } } }, ctx);
    await waitOnExecutionContext(ctx);
    expect(response.status).toBe(503); expect(meter.queries).toHaveLength(0);
});

it('groups IPv6 aliases and rotating suffixes without merging independent networks or IPv4 sources', () => {
    expect(requestSource('2001:DB8::1')).toBe(requestSource('2001:0db8:0000:0000::abcd'));
    expect(requestSource('2001:db8:1::1')).not.toBe(requestSource('2001:db8:2::1'));
    expect(requestSource('::ffff:192.0.2.1')).toBe(requestSource('192.0.2.1'));
    expect(requestSource('192.0.2.1')).not.toBe(requestSource('192.0.2.2'));
});

it('reads a session once per request and continues to observe immediate suspension and revocation', async () => {
    const client = harness(); await client.verify(); const cookie = await client.signin();
    const meter = observeSql(env.DB); client.bindings.DB = meter.database;
    const current = await client.request('/api/auth/get-session', { cookie });
    expect(current.status).toBe(200); expect(await current.json()).toHaveProperty('user.email', 'person@example.test');
    expect(meter.queries.filter((sql) => /from\s+"?session"?\s/i.test(sql))).toHaveLength(1);
    expect(meter.queries.some((sql) => sql.includes('siteBranding'))).toBe(false);
    await env.DB.prepare('UPDATE user SET banned = 1').run();
    const banned = await client.request('/api/auth/get-session', { cookie });
    expect(banned.status).toBe(403); expect(await banned.json()).toEqual({ code: 'USER_BANNED' });
    await env.DB.prepare('UPDATE user SET banned = 0').run();
    await env.DB.prepare('DELETE FROM session').run();
    expect(await (await client.request('/api/auth/get-session', { cookie })).json()).toBeNull();
});

it('loads business scopes for discovery but skips the catalog and branding for JWKS', async () => {
    const client = harness(), meter = observeSql(env.DB);
    client.bindings.DB = meter.database;
    expect((await client.request('/api/auth/jwks')).status).toBe(200);
    expect(meter.queries.some((sql) => /siteBranding|apiPermission/.test(sql))).toBe(false);
    meter.queries.length = 0;
    expect((await client.request('/api/auth/.well-known/openid-configuration')).status).toBe(200);
    expect(meter.queries.filter((sql) => sql.includes('apiPermission'))).toHaveLength(1);
});

it('uses the first session page itself to determine whether another session exists', async () => {
    const client = harness(); await client.verify(); const cookie = await client.signin();
    const meter = observeSql(env.DB); client.bindings.DB = meter.database;
    const response = await client.request('/api/account/sessions?limit=1', { cookie });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ hasOtherSessions: false });
    expect(meter.queries.some((sql) => /SELECT 1 FROM "session" WHERE "userId"/i.test(sql))).toBe(false);
});

it('checks only the current browser bindings when clearing unproven account slots on sign-in', async () => {
    const client = harness();
    await client.verify();
    const meter = observeSql(env.DB);
    client.bindings.DB = meter.database;
    await client.signin();
    const cleanup = meter.queries.find((sql) => sql.startsWith('UPDATE "browserAccount"') && sql.includes('"lastUsedAt" < ?'))!;
    const plan = await env.DB.prepare('EXPLAIN QUERY PLAN ' + cleanup).bind('browser', new Date().toISOString(), '[]').all<{ detail: string }>();
    const steps = plan.results.map(({ detail }) => detail);
    expect(steps).toContainEqual(expect.stringMatching(/SEARCH browserAccount USING INDEX \S+ \(browserHash=\?\)/));
    expect(steps).toContainEqual(expect.stringMatching(/SEARCH s USING INDEX \S+ \(id=\?\)/));
    expect(steps.some((step) => /^SCAN (session|s)\b/.test(step))).toBe(false);
});

it('reuses the account registry snapshot and avoids delivery scans for login-flow bookkeeping', async () => {
    const client = harness(); await client.verify(); const cookie = await client.signin();
    const meter = observeSql(env.DB); client.bindings.DB = meter.database;
    const accounts = await client.request('/api/browser/accounts', { cookie });
    expect(accounts.status).toBe(200);
    expect(meter.queries.filter((sql) => /FROM "browserAccount" a/.test(sql))).toHaveLength(1);
    meter.queries.length = 0;
    expect((await client.request('/api/browser/auth-flows', { cookie, body: { kind: 'login', locale: 'en-US' } })).status).toBe(200);
    expect(meter.queries.some((sql) => /FROM "browserAccount" a/.test(sql))).toBe(false);
    expect(meter.queries.filter((sql) => /FROM "browserAuthFlow"/.test(sql))).toHaveLength(1);
    expect(meter.queries.filter((sql) => /webhookDelivery|maintenanceCursor/.test(sql))).toHaveLength(0);
    meter.queries.length = 0;
    expect((await client.request('/api/auth/update-user', { cookie, body: { name: 'Updated fixture' } })).status).toBe(200);
    expect(meter.queries.some((sql) => /webhookDelivery/.test(sql))).toBe(true);
});

it('uses the accounts selected for revocation to clear the matching cookies', async () => {
    const client = harness(); await client.verify(); const cookie = await client.signin();
    const meter = observeSql(env.DB); client.bindings.DB = meter.database;
    const response = await client.request('/api/browser/accounts/sign-out-all', { cookie, body: {} });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().some((value) => value.startsWith('better-auth.session_token_multi-') && value.includes('Max-Age=0'))).toBe(true);
    // One independent audit actor lookup and one revocation lookup.
    expect(meter.queries.filter((sql) => /FROM "browserAccount" a/.test(sql))).toHaveLength(2);
});

it.each([
    ['/api/auth/social/flow', 'social_flow'],
    ['/api/auth/two-factor/verify-totp', 'two_factor'],
])('resolves only a single live flow in the same browser for %s', async (path, name) => {
    const client = harness();
    const begin = async (cookie?: string) => {
        const response = await client.request('/api/browser/auth-flows', { cookie, body: { kind: 'login', locale: 'en-US' } });
        expect(response.status).toBe(200);
        return { id: (await response.json<{ flowId: string }>()).flowId, cookie: cookies(response) };
    };
    const first = await begin(), second = await begin(first.cookie), otherBrowser = await begin();
    const meter = observeSql(env.DB);
    client.bindings.DB = meter.database;
    const cookie = [first.cookie, ...[first.id, second.id, otherBrowser.id, crypto.randomUUID()]
        .map((id) => `better-auth.${name}_flow-${id}=fixture`)].join('; ');
    async function selected(explicitId?: string) {
        meter.queries.length = 0;
        const headers = new Headers({ cookie });
        if (explicitId) headers.set('X-Loginflare-Flow', explicitId);
        const response = await browserRequest(new Request(origin + path, { headers }), client.bindings,
            async (request) => Response.json(request.headers.get('X-Loginflare-Flow')));
        return response.json();
    }
    const flowReads = () => meter.queries.filter((sql) => sql.includes('FROM "browserAuthFlow"')).length;
    expect(await selected()).toBeNull();
    expect(flowReads()).toBe(1);
    expect(await selected(first.id)).toBe(first.id);
    const explicitReads = flowReads();
    await env.DB.prepare('UPDATE "browserAuthFlow" SET "expiresAt" = 0 WHERE "id" = ?').bind(second.id).run();
    expect(await selected()).toBe(first.id);
    // Both paths revalidate the selection at the session boundary.
    expect(flowReads()).toBe(explicitReads);
});
