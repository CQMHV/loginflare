import { env } from 'cloudflare:workers';
import { applyD1Migrations, createExecutionContext, reset, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import app from '../src/server/index';
import { requestSource } from '../src/server/request-budget';
import { harness, origin } from './helpers';

// Keep the real Miniflare binding configured by vitest.config.ts (600 / 60s).
// These assertions describe one local counter, not the production API's
// eventually consistent counts across Cloudflare locations and isolates.
beforeEach(async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => { throw new Error('Request-budget tests prohibit outbound traffic'); });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await reset(); });

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function awayFromRollover() {
    const remaining = 60_000 - Date.now() % 60_000;
    // The installed Miniflare aligns its windows to wall-clock minutes.
    // Avoid a boundary during the short burst without changing its clock.
    if (remaining < 10_000) await pause(remaining + 100);
}

function fixture() {
    const client = harness();
    client.bindings.LOGINFLARE_WORKER_NAME = `isolated-request-budget-${crypto.randomUUID()}`;
    let reads = 0;
    client.bindings.DB = new Proxy(env.DB, { get(target, property) {
        if (property === 'prepare') return (sql: string) => { reads++; return target.prepare(sql); };
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
    } });
    return {
        bindings: client.bindings,
        reads: () => reads,
        async request(path = '/api/readiness', ip = '192.0.2.210', method = 'GET', extra: Record<string, string> = {}) {
            const context = createExecutionContext();
            const response = await app.fetch(new Request(origin + path, {
                method, headers: { ...extra, 'CF-Connecting-IP': ip },
            }), client.bindings, context);
            await waitOnExecutionContext(context);
            return response;
        },
    };
}

async function fill(binding: RateLimit, key: string, count = 600) {
    const results = await Promise.all(Array.from({ length: count }, () => binding.limit({ key })));
    expect(results.every((result) => result.success)).toBe(true);
}

it('admits 600 real Worker requests, then rejects before SQL while keeping GET/HEAD exemptions usable', async () => {
    await awayFromRollover();
    const client = fixture();
    const responses = [];
    for (let batch = 0; batch < 30; batch++) {
        responses.push(...await Promise.all(Array.from({ length: 20 }, () => client.request())));
    }
    expect(responses).toHaveLength(600);
    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(client.reads()).toBe(600);
    const before = client.reads();
    // With the counter exhausted, production installation resolution must
    // also stay behind admission; no installation database is needed here.
    client.bindings.APP_ENV = 'staging';
    const denied = await client.request();
    expect(denied.status).toBe(429);
    expect(await denied.json()).toEqual({ code: 'TOO_MANY_REQUESTS' });
    expect(denied.headers.get('Retry-After')).toBe('60');
    expect(denied.headers.get('Cache-Control')).toBe('no-store');
    expect(denied.headers.get('X-Request-ID')).toBeTruthy();
    for (const path of ['/api/health', '/assets/logo.svg', '/favicon.svg']) {
        for (const method of ['GET', 'HEAD']) expect((await client.request(path, undefined, method)).status).toBe(200);
        expect((await client.request(path, undefined, 'POST')).status).toBe(429);
    }
    // Client-supplied forwarding and account headers cannot pick a new budget.
    expect((await client.request('/api/readiness', undefined, 'GET', {
        'X-Forwarded-For': '192.0.2.211', 'X-Real-IP': '192.0.2.212', 'X-Loginflare-Account': crypto.randomUUID(),
    })).status).toBe(429);
    expect(client.reads()).toBe(before);
}, 45_000);

it('isolates sources and Worker names but deliberately shares a NAT or IPv6 /64 budget', async () => {
    await awayFromRollover();
    const client = fixture(), name = client.bindings.LOGINFLARE_WORKER_NAME;
    await fill(client.bindings.REQUEST_LIMITER, `${name}:${requestSource('2001:db8:1:2::1')}`);
    expect((await client.request('/api/readiness', '2001:0db8:0001:0002::abcd')).status).toBe(429);
    expect(client.reads()).toBe(0);
    expect((await client.request('/api/readiness', '2001:db8:1:3::1')).status).toBe(200);
    await fill(client.bindings.REQUEST_LIMITER, `${name}:192.0.2.210`, 599);
    expect((await client.request('/api/readiness', undefined, 'GET', { Cookie: 'client=one' })).status).toBe(200);
    expect((await client.request('/api/readiness', undefined, 'GET', { Cookie: 'client=two' })).status).toBe(429);
    expect((await client.request('/api/readiness', '192.0.2.211')).status).toBe(200);
    client.bindings.LOGINFLARE_WORKER_NAME += '-another-worker';
    expect((await client.request('/api/readiness')).status).toBe(200);
}, 45_000);

it('resumes after a real local 60-second window rollover even when blocked requests continue', async () => {
    await awayFromRollover();
    const client = fixture();
    await fill(client.bindings.REQUEST_LIMITER, `${client.bindings.LOGINFLARE_WORKER_NAME}:192.0.2.210`);
    expect((await client.request()).status).toBe(429);
    expect(client.reads()).toBe(0);
    const deadline = (Math.floor(Date.now() / 60_000) + 1) * 60_000 + 150;
    while (Date.now() < deadline) {
        await pause(Math.min(5000, deadline - Date.now()));
        if (Date.now() < deadline - 1000) expect((await client.request()).status).toBe(429);
    }
    expect((await client.request()).status).toBe(200);
    expect(client.reads()).toBe(1);
}, 90_000);
