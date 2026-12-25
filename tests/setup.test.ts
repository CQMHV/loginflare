import { env } from 'cloudflare:workers';
import { applyD1Migrations, createExecutionContext, reset } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from '../src/server/index';
import type { Env } from '../src/server/config';
import { instanceEnv, readInstallation } from '../src/server/setup';
import { reserveMail } from '../src/server/mail-budget';
import { cookies } from './helpers';
import { requiredMigrations, requireSchema } from '../src/server/schema-readiness';

const canonical = 'https://auth.example.test';
const progress = 'https://instance.account.workers.dev';
const adminEmail = 'owner@example.test';
const password = 'Example test password only';

beforeEach(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));
afterEach(async () => { vi.unstubAllGlobals(); await reset(); });

function fixture() {
    const messages: { to: string; text: string }[] = [];
    const deployment: Env = {
        ...env, APP_ENV: 'production', PUBLIC_ASSETS_URL: '',
        EMAIL: { send: vi.fn(async (message) => { messages.push(message); return { messageId: 'fixture' }; }) } as Env['EMAIL'],
    };
    const initialize = async () => {
        await env.DB.prepare('CREATE TABLE lfReleaseMigration (name TEXT PRIMARY KEY, digest TEXT NOT NULL)').run();
        await env.DB.batch(requiredMigrations.map(({ name, digest }) => env.DB.prepare('INSERT INTO lfReleaseMigration (name, digest) VALUES (?, ?)').bind(name, digest)));
        const instanceId = crypto.randomUUID();
        deployment.LOGINFLARE_INSTANCE_ID = instanceId;
        const adminHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([instanceId, adminEmail])));
        const adminDigest = Array.from(new Uint8Array(adminHash), (b) => b.toString(16).padStart(2, '0')).join('');
        const material = JSON.stringify({ instanceId, origin: canonical, emailFrom: 'noreply@notify.example.test',
            adminDigest, authSecret: 'a'.repeat(96), siteKey: 'production-site', turnstileSecret: 'production-secret' });
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
        const fingerprint = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
        await deployment.PRIVATE!.put('installation.json', material);
        await env.DB.prepare(`INSERT INTO lfInstallation (id, instanceId, origin, zoneName, adminEmail, fingerprint)
            VALUES (1, ?, ?, 'example.test', ?, ?)`).bind(instanceId, canonical, adminEmail, fingerprint).run();
    };
    const request = (path: string, body?: object, origin = canonical, runtime = deployment, headers: Record<string, string> = {}) => worker.fetch(new Request(origin + path, {
        method: body ? 'POST' : 'GET',
        headers: { ...(body ? { Origin: origin, 'Content-Type': 'application/json', 'x-captcha-response': 'test-solution' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
    }), runtime, createExecutionContext());
    const invite = async () => {
        expect((await request('/api/setup/invite', { locale: 'en-US' })).status).toBe(202);
        const token = messages.at(-1)?.text.match(/#([0-9a-f]{64})/)?.[1];
        expect(token).toHaveLength(64);
        return token!;
    };
    return { deployment, request, invite, initialize, messages };
}

it('offers only the email claim flow and never provisions infrastructure from a request', async () => {
    const f = fixture();
    expect((await f.request('/api/setup/status')).status).toBe(503);
    await f.initialize();
    expect((await f.request('/api/setup/start', {})).status).toBe(404);
    expect((await f.request('/', undefined, progress)).headers.get('Location')).toBe(canonical + '/setup');
    const response = await f.request('/api/setup/status', undefined, progress);
    expect(await response.json()).toEqual({ canonical: false, completed: false, publicUrl: canonical,
        branding: { name: 'Loginflare', logoUrl: expect.any(String) } });
});

it('checks uncached instance material for readiness and keeps liveness independent', async () => {
    const f = fixture();
    await f.initialize();
    await env.DB.prepare('UPDATE lfInstallation SET completedAt = ?').bind(Date.now()).run();
    const row = (await readInstallation(env.DB))!;
    await instanceEnv(f.deployment, row);
    const ready = await f.request('/api/readiness');
    expect(ready.status).toBe(200);
    expect(ready.headers.get('Cache-Control')).toBe('no-store');
    const original = await (await f.deployment.PRIVATE!.get('installation.json'))!.text();
    await f.deployment.PRIVATE!.put('installation.json', original + ' ');
    expect(await (await f.request('/api/readiness')).json()).toEqual({ status: 'unavailable' });
    expect((await f.request('/api/readiness')).status).toBe(503);
    expect((await f.request('/api/health')).status).toBe(200);
    await f.deployment.PRIVATE!.delete('installation.json');
    expect((await f.request('/api/readiness')).status).toBe(503);
});

it('blocks business and readiness for missing migrations while leaving setup and liveness available', async () => {
    const f = fixture();
    await f.initialize();
    await env.DB.prepare('UPDATE lfInstallation SET completedAt = ?').bind(Date.now()).run();
    const migration = requiredMigrations.at(-1)!;
    await env.DB.prepare('DELETE FROM lfReleaseMigration WHERE name = ?').bind(migration.name).run();
    expect((await f.request('/api/health')).status).toBe(200);
    expect((await f.request('/api/setup/status', undefined, progress)).status).toBe(200);
    expect((await f.request('/api/readiness')).status).toBe(503);
    const blocked = await f.request('/api/auth/get-session');
    expect(blocked.status).toBe(503);
    expect(await blocked.json()).toEqual({ code: 'SCHEMA_UPGRADE_REQUIRED' });
    await env.DB.prepare('INSERT INTO lfReleaseMigration (name, digest) VALUES (?, ?)').bind(migration.name, migration.digest).run();
    expect((await f.request('/api/readiness')).status).toBe(200);
    expect((await f.request('/api/auth/get-session')).status).toBe(200);
});

it('shares schema reads within one instance, checks fresh readiness and never reuses another identity', async () => {
    const f = fixture();
    await f.initialize();
    const read = vi.spyOn(env.DB, 'prepare');
    try {
        await Promise.all([requireSchema(env.DB, 'instance-one'), requireSchema(env.DB, 'instance-one')]);
        await requireSchema(env.DB, 'instance-one');
        expect(read.mock.calls.filter(([sql]) => sql.startsWith('SELECT name, digest')).length).toBe(1);
        await requireSchema(env.DB, 'instance-two');
        await requireSchema(env.DB, 'instance-two', true);
        expect(read.mock.calls.filter(([sql]) => sql.startsWith('SELECT name, digest')).length).toBe(3);
    } finally { read.mockRestore(); }
});

it('does not report dependency failures as healthy readiness', async () => {
    const f = fixture();
    const prepare = vi.spyOn(env.DB, 'prepare').mockImplementation(() => { throw new Error('private database failure'); });
    try {
        expect((await f.request('/api/health')).status).toBe(200);
        const response = await f.request('/api/readiness');
        expect(response.status).toBe(503);
        expect(await response.text()).not.toContain('private database failure');
    } finally { prepare.mockRestore(); }
});

it('returns a retryable quota response without sending a setup invitation', async () => {
    const f = fixture(); await f.initialize();
    for (let i = 0; i < 3; i++) await reserveMail(env.DB, adminEmail);
    const denied = await f.request('/api/setup/invite', { locale: 'en-US' });
    expect(denied.status).toBe(429); expect(await denied.json()).toEqual({ code: 'TOO_MANY_REQUESTS' });
    expect(Number(denied.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(f.messages).toHaveLength(0);
    expect((await readInstallation(env.DB))?.invitationHash).toBeNull();
    expect((await f.request('/api/setup/invite', {})).status).toBe(429);
});

it('never reports an invitation as sent during the cooldown after a delivery failure', async () => {
    const f = fixture();
    await f.initialize();
    vi.mocked(f.deployment.EMAIL.send).mockRejectedValueOnce(new Error('provider unavailable'));
    expect((await f.request('/api/setup/invite', {})).status).toBe(503);
    const retry = await f.request('/api/setup/invite', {});
    expect(retry.status).toBe(429);
    expect(Number(retry.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(f.messages).toHaveLength(0);
    await env.DB.prepare('UPDATE lfInstallation SET lastInvitationAt = 0').run();
    await f.invite();
    expect(f.messages).toHaveLength(1);
});

it('checks the installation identity on cache hits and invalidates cached material after a failed fresh read', async () => {
    const f = fixture();
    await f.initialize();
    const row = (await readInstallation(env.DB))!;
    await instanceEnv(f.deployment, row);
    await expect(instanceEnv(f.deployment, { ...row, origin: 'https://other.example.test' })).rejects.toThrow('INSTANCE_KEYS_MISMATCH');
    await expect(instanceEnv(f.deployment, { ...row, zoneName: 'other.test' })).rejects.toThrow('INSTANCE_KEYS_MISMATCH');
    await f.deployment.PRIVATE!.put('installation.json', 'x'.repeat(16_385));
    await expect(instanceEnv(f.deployment, row, true)).rejects.toThrow('INSTANCE_KEYS_MISMATCH');
    await expect(instanceEnv(f.deployment, row)).rejects.toThrow('INSTANCE_KEYS_MISMATCH');
});

it('does not invite or claim a different mailbox if the installation record changes', async () => {
    const f = fixture(); await f.initialize();
    const token = await f.invite();
    await env.DB.prepare('UPDATE lfInstallation SET adminEmail = ?').bind('another@example.test').run();
    expect((await f.request('/api/setup/invite', {})).status).toBe(503);
    expect((await f.request('/api/setup/claim', { token, username: 'admin', password })).status).toBe(503);
    expect(f.messages).toHaveLength(1);
    expect(await env.DB.prepare('SELECT count(*) FROM "user"').first('count(*)')).toBe(0);
});

it('sends only to the deployment mailbox, then atomically creates a sign-in capable administrator once', async () => {
    const f = fixture();
    await f.initialize();
    expect((await f.request('/api/setup/invite', { email: 'attacker@example.test' })).status).toBe(400);
    expect((await f.request('/api/setup/invite', {}, progress)).status).toBe(404);
    expect((await f.request('/api/auth/.well-known/openid-configuration')).status).toBe(503);
    expect((await f.request('/api/auth/oauth2/authorize')).status).toBe(503);
    expect((await f.request('/api/auth/sign-up/email', { email: adminEmail, password })).status).toBe(503);
    const token = await f.invite();
    await f.invite();
    expect(f.messages).toHaveLength(1);
    expect(f.messages[0]?.to).toBe(adminEmail);
    const before = await readInstallation(env.DB);
    expect(before?.invitationHash).not.toBe(token);
    expect(await env.DB.prepare('SELECT count(*) AS count FROM "user"').first('count')).toBe(0);

    await env.DB.prepare(`CREATE TRIGGER reject_setup_account BEFORE INSERT ON account
        BEGIN SELECT RAISE(ABORT, 'TEST_ROLLBACK'); END`).run();
    const input = { token, username: 'First_Admin', password };
    expect((await f.request('/api/setup/claim', input)).status).toBe(503);
    expect((await readInstallation(env.DB))?.invitationHash).toBe(before?.invitationHash);
    expect(await env.DB.prepare('SELECT count(*) AS count FROM "user"').first('count')).toBe(0);
    await env.DB.prepare('DROP TRIGGER reject_setup_account').run();
    const outcomes = await Promise.all([f.request('/api/setup/claim', input), f.request('/api/setup/claim', input)]);
    expect(outcomes.filter(({ ok }) => ok)).toHaveLength(1);
    expect(await env.DB.prepare('SELECT username, email, emailVerified, role FROM "user"').all()).toMatchObject({
        results: [{ username: 'first_admin', email: adminEmail, emailVerified: 1, role: 'admin' }],
    });
    expect((await readInstallation(env.DB))?.invitationHash).toBeNull();
    expect((await f.request('/api/setup/invite', {})).status).toBe(404);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
        expect(new URL(input instanceof Request ? input.url : String(input)).origin).toBe('https://challenges.cloudflare.com');
        return Response.json({ success: true });
    });
    const firstFlow = await f.request('/api/browser/auth-flows', { kind: 'login', locale: 'en-US' }, canonical, f.deployment, { Cookie: 'site_preference=dark; __Secure-loginflare.browser=stale.invalid; language=en-US' });
    expect(firstFlow.status, await firstFlow.clone().text()).toBe(200);
    expect(firstFlow.headers.getSetCookie().some((cookie) => cookie.startsWith('__Secure-loginflare.browser=') && cookie.includes('Secure'))).toBe(true);
    const signedIn = await f.request('/api/auth/sign-in/email', { email: adminEmail, password }, canonical, f.deployment, { Cookie: 'site_preference=dark; __Secure-loginflare.browser=stale.invalid' });
    expect(signedIn.status, await signedIn.clone().text()).toBe(200);
    const signedInHeaders = { Cookie: cookies(signedIn) };
    const signedOut = await f.request('/api/auth/sign-out', {}, canonical, f.deployment, signedInHeaders);
    expect(signedOut.status, await signedOut.clone().text()).toBe(200);
    expect(await (await f.request('/api/auth/get-session', undefined, canonical, f.deployment, signedInHeaders)).json()).toBeNull();
    const signedInByUsername = await f.request('/api/auth/sign-in/username', { username: input.username, password, rememberMe: false });
    expect(signedInByUsername.status, await signedInByUsername.clone().text()).toBe(200);
    const session = await f.request('/api/auth/get-session', undefined, canonical, f.deployment, { Cookie: cookies(signedInByUsername) });
    expect(session.status, await session.clone().text()).toBe(200);
    expect(await session.json()).toMatchObject({ user: { username: 'first_admin' } });
    const discovery = await f.request('/api/auth/.well-known/openid-configuration');
    expect(discovery.status).toBe(200);
    expect(await discovery.json()).toMatchObject({ issuer: canonical + '/api/auth' });
    expect((await f.request('/api/auth/.well-known/openid-configuration', undefined, progress)).status).toBe(503);
});

it('fails closed when a rebuilt Worker has no matching private material', async () => {
    const f = fixture();
    await f.initialize();
    const row = (await readInstallation(env.DB))!;
    const source = await f.deployment.PRIVATE!.get('installation.json');
    expect(source).toBeTruthy();
    await expect(instanceEnv({ ...f.deployment, PRIVATE: undefined }, row)).rejects.toThrow('INSTANCE_KEYS_MISSING');
    await f.deployment.PRIVATE!.put('installation.json', 'wrong data');
    await expect(instanceEnv(f.deployment, row)).rejects.toThrow('INSTANCE_KEYS_MISMATCH');
    expect(await f.deployment.PRIVATE!.get('installation.json').then((object) => object?.text())).toBe('wrong data');
});
