import { env } from 'cloudflare:workers';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { maintainDatabase } from '../src/server/maintenance';
import { observeSql } from './observe-sql';
import { interceptSql } from './sql-race';

beforeEach(async () => { await applyD1Migrations(env.DB, env.TEST_MIGRATIONS); });
afterEach(async () => { await reset(); });

const iso = (value: number) => new Date(value).toISOString();
async function fixture(now: number) {
    await env.DB.prepare(`INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "role", "banned") VALUES ('owner', 'Owner', 'owner@example.test', 1, ?, ?, 'user', 0)`)
        .bind(iso(now), iso(now)).run();
    await env.DB.prepare('INSERT INTO "oauthClient" ("id", "clientId", "redirectUris") VALUES (?, ?, ?)')
        .bind('client-row', 'client', '["https://client.example.test/callback"]').run();
    await addSession('origin', now + 3_600_000, now);
}
function sessionStatement(id: string, expiresAt: number, now: number) {
    return env.DB.prepare('INSERT INTO "session" ("id", "token", "userId", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, `session:${id}`, 'owner', iso(expiresAt), iso(now), iso(now));
}
async function addSession(id: string, expiresAt: number, now: number) { await sessionStatement(id, expiresAt, now).run(); }
function accessStatement(id: string, sessionId: string, expiresAt: number, now: number) {
    return env.DB.prepare(`INSERT INTO "oauthAccessToken" ("id", "token", "clientId", "sessionId", "userId", "authorizationCodeId", "expiresAt", "createdAt", "scopes") VALUES (?, ?, 'client', ?, 'owner', ?, ?, ?, ?)`)
        .bind(id, `access:${id}`, sessionId, `grant:${id}`, iso(expiresAt), iso(now), '["openid"]');
}

it.each(['oauthAccessToken', 'oauthRefreshToken'] as const)('requires a canonical active origin for a new %s grant while preserving offline grant policy', async (table) => {
    const now = Date.now();
    await fixture(now);
    const issue = (id: string, grant: string, sessionId: string | null = 'origin') => env.DB.prepare(`INSERT INTO "${table}"
        ("id", "token", "clientId", "sessionId", "userId", "authorizationCodeId", "expiresAt", "createdAt", "scopes")
        VALUES (?, ?, 'client', ?, 'owner', ?, ?, ?, ?)`)
        .bind(id, `token:${id}`, sessionId, grant, iso(now + 3_600_000), iso(now), '["openid","offline_access"]').run();
    await issue('canonical', 'existing-grant');
    await env.DB.prepare('UPDATE "session" SET "expiresAt" = ? WHERE "id" = ?').bind(now + 3_600_000, 'origin').run();
    await expect(issue('numeric-origin', 'numeric-grant')).rejects.toThrow('OAUTH_GRANT_UNAVAILABLE');
    await env.DB.prepare('UPDATE "session" SET "expiresAt" = ? WHERE "id" = ?').bind(iso(now - 600_000), 'origin').run();
    await expect(issue('expired-origin', 'expired-grant')).rejects.toThrow('OAUTH_GRANT_UNAVAILABLE');
    // An existing offline grant may outlive the original session, retaining its
    // authoritative policy row even when native refresh detaches the session.
    await issue('offline-successor', 'existing-grant', null);
    expect(await env.DB.prepare('SELECT "originalSessionId" FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = ?')
        .bind('existing-grant').first('originalSessionId')).toBe('origin');
    await env.DB.prepare('UPDATE "session" SET "expiresAt" = ?, "oauthRevokedAt" = ? WHERE "id" = ?')
        .bind(iso(now + 3_600_000), iso(now), 'origin').run();
    await expect(issue('revoked-origin', 'new-grant')).rejects.toThrow('OAUTH_GRANT_UNAVAILABLE');
    await expect(issue('revoked-successor', 'existing-grant', null)).rejects.toThrow('OAUTH_GRANT_UNAVAILABLE');
});

it('collects only proofs and counters past expiry plus the safety buffer', async () => {
    const now = Date.now();
    await fixture(now);
    await env.DB.prepare(`INSERT INTO "socialConnection" ("id", "name", "type", "config", "createdAt", "updatedAt") VALUES ('connection', 'Test', 'oauth2', '{}', ?, ?)`)
        .bind(iso(now), iso(now)).run();
    for (const [id, expiresAt] of [['old', now - 600_000], ['buffer', now - 60_000], ['live', now + 60_000]] as const) {
        await env.DB.batch([
            env.DB.prepare(`INSERT INTO "socialFlow" ("id", "connectionId", "revision", "browserHash", "purpose", "stage", "data", "expiresAt") VALUES (?, 'connection', 0, 'hash', 'login', 'email', 'encrypted', ?)`)
                .bind(`flow:${id}`, expiresAt),
            env.DB.prepare(`INSERT INTO "securityProof" ("id", "userId", "sessionId", "purpose", "expiresAt") VALUES (?, 'owner', 'origin', 'link', ?)`)
                .bind(`security:${id}`, expiresAt),
            env.DB.prepare('INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest", "expiresAt") VALUES (?, ?, 1, ?, ?)').bind(`rate:${id}`, id, expiresAt - 60_000, expiresAt),
            env.DB.prepare('INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)').bind(`proof:${id}`, `proof:${id}`, 'owner', iso(expiresAt), iso(now), iso(now)),
            env.DB.prepare('INSERT INTO "emailChallenge" ("id", "userId", "emailId", "purpose", "codeHash", "expiresAt", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?)').bind(`challenge:${id}`, 'owner', 'primary:owner', 'verify', 'hashed-code', expiresAt, now),
        ]);
    }
    const result = await maintainDatabase(env, now);
    expect(result.deleted).toMatchObject({ rateLimit: 1, verification: 1, emailChallenge: 1, socialFlow: 1, securityProof: 1 });
    for (const table of ['rateLimit', 'verification', 'emailChallenge', 'socialFlow', 'securityProof']) expect(await env.DB.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).first('count')).toBe(2);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM "user"').first('count')).toBe(1);
});

it('retains rotated refresh tombstones until their own expiry and preserves a longer-lived access child', async () => {
    const now = Date.now();
    await fixture(now);
    for (const [id, expiresAt] of [['rotated', now + 600_000], ['expired', now - 600_000], ['parent', now - 600_000]] as const) {
        await env.DB.prepare(`INSERT INTO "oauthRefreshToken" ("id", "token", "clientId", "sessionId", "userId", "authorizationCodeId", "expiresAt", "createdAt", "revoked", "rotatedAt", "scopes") VALUES (?, ?, 'client', 'origin', 'owner', ?, ?, ?, ?, ?, ?)`)
            .bind(id, `refresh:${id}`, `grant:${id}`, iso(expiresAt), iso(now - 86_400_000), iso(now - 86_400_000), iso(now - 86_400_000), '["openid","offline_access"]').run();
    }
    await accessStatement('child', 'origin', now + 3_600_000, now).run();
    await env.DB.prepare('UPDATE "oauthAccessToken" SET "refreshId" = ? WHERE "id" = ?').bind('parent', 'child').run();
    await maintainDatabase(env, now);
    expect(await env.DB.prepare('SELECT "id" FROM "oauthRefreshToken" ORDER BY "id"').all()).toMatchObject({ results: [{ id: 'parent' }, { id: 'rotated' }] });
    expect(await env.DB.prepare('SELECT "refreshId" FROM "oauthAccessToken" WHERE "id" = ?').bind('child').first('refreshId')).toBe('parent');
});

it('does not detach a live access token by deleting its expired session', async () => {
    const now = Date.now();
    await fixture(now);
    await accessStatement('live-access', 'origin', now + 600_000, now).run();
    await env.DB.prepare('UPDATE "session" SET "expiresAt" = ? WHERE "id" = ?').bind(iso(now - 600_000), 'origin').run();
    await addSession('unreferenced', now - 600_000, now);
    await maintainDatabase(env, now);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM "session" WHERE "id" = ?').bind('origin').first('count')).toBe(1);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM "session" WHERE "id" = ?').bind('unreferenced').first('count')).toBe(0);
    expect(await env.DB.prepare('SELECT "sessionId" FROM "oauthAccessToken" WHERE "id" = ?').bind('live-access').first('sessionId')).toBe('origin');
});

it('collects orphaned grants but defers an original session that can still issue credentials', async () => {
    const now = Date.now();
    await fixture(now);
    for (const [id, originalSessionId] of [['orphan', 'missing-session'], ['active-origin', 'origin']] as const) {
        await env.DB.prepare('INSERT INTO "oauthGrantPolicy" ("authorizationCodeId", "userId", "clientId", "originalSessionId", "gcAfter") VALUES (?, ?, ?, ?, ?)')
            .bind(id, 'owner', 'client', originalSessionId, iso(now - 600_000)).run();
    }
    await maintainDatabase(env, now);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = ?').bind('orphan').first('count')).toBe(0);
    expect(await env.DB.prepare('SELECT "gcAfter" FROM "oauthGrantPolicy" WHERE "authorizationCodeId" = ?').bind('active-origin').first('gcAfter')).toBe(iso(now + 3_600_000));
});

it('makes progress past a full first page of referenced expired sessions across scheduled runs', async () => {
    const now = Date.now();
    await fixture(now);
    const blocked = Array.from({ length: 1_000 }, (_, index) => `blocked:${String(index).padStart(3, '0')}`);
    await env.DB.batch(blocked.map((id) => sessionStatement(id, now + 3_600_000, now)));
    await env.DB.batch(blocked.map((id) => accessStatement(`access:${id}`, id, now + 3_600_000, now)));
    await env.DB.prepare('UPDATE "session" SET "expiresAt" = ? WHERE "id" LIKE ?').bind(iso(now - 3_600_000), 'blocked:%').run();
    await addSession('later-unreferenced', now - 600_000, now);
    for (let run = 0; run < 3; run++) {
        const result = await maintainDatabase(env, now);
        expect(result.batches).toBeLessThanOrEqual(20);
    }
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM "session" WHERE "id" = ?').bind('later-unreferenced').first('count')).toBe(0);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM "session" WHERE "id" LIKE ?').bind('blocked:%').first('count')).toBe(blocked.length);
});

it('collects full pages with one delete per table and keeps live grants deferred', async () => {
    const now = Date.now();
    await fixture(now);
    const ids = (length: number) => JSON.stringify(Array.from({ length }, (_, i) => `page:"${i}"`));
    await env.DB.prepare(`INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest", "expiresAt")
        SELECT value, value, 1, ?, ? FROM json_each(?)`).bind(now - 660_000, now - 600_000, ids(2_500)).run();
    await env.DB.prepare(`INSERT INTO "oauthGrantPolicy" ("authorizationCodeId", "userId", "clientId", "originalSessionId", "gcAfter")
        SELECT value, 'owner', 'client', CASE WHEN key % 2 = 0 THEN 'origin' ELSE 'missing' END, ? FROM json_each(?)`)
        .bind(iso(now - 600_000), ids(500)).run();
    const meter = observeSql(env.DB);
    const result = await maintainDatabase({ DB: meter.database, AVATARS: env.AVATARS }, now, () => 0);
    expect(result.deleted).toMatchObject({ rateLimit: 2_500, oauthGrantPolicy: 250 });
    expect(result.deferred).toBe(250);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM "oauthGrantPolicy" WHERE "gcAfter" = ?').bind(iso(now + 3_600_000)).first('n')).toBe(250);
    expect(meter.queries.filter((sql) => /^DELETE FROM "(rateLimit|oauthGrantPolicy)"/.test(sql))).toHaveLength(2);
});

it('stops before scanning or deleting when its wall-clock budget is spent', async () => {
    const now = Date.now();
    let calls = 0;
    const meter = observeSql(env.DB);
    const result = await maintainDatabase({ DB: meter.database, AVATARS: env.AVATARS }, now, () => calls++ === 0 ? 0 : 20_001);
    expect(result).toMatchObject({ batches: 0, deleted: {}, budgetExhausted: true });
    expect(meter.queries).toEqual([]);
});

it('checks the cascade from expired sessions to proofs through the session index', async () => {
    const plan = await env.DB.prepare('EXPLAIN QUERY PLAN DELETE FROM "session" WHERE "id" = ?')
        .bind('expired').all<{ detail: string }>();
    expect(plan.results.some(({ detail }) => detail.includes('securityProof_sessionId_idx'))).toBe(true);
    const now = Date.now();
    await fixture(now);
    await addSession('expired', now - 600_000, now);
    for (const id of ['expired', 'origin']) {
        await env.DB.prepare(`INSERT INTO "securityProof" ("id", "userId", "sessionId", "purpose", "expiresAt")
            VALUES (?, 'owner', ?, 'link', ?)`).bind(id, id, now + 10_000).run();
    }
    await maintainDatabase(env, now);
    expect((await env.DB.prepare('SELECT "id" FROM "securityProof"').all()).results).toEqual([{ id: 'origin' }]);
});

async function expiredSessions(count: number, now: number) {
    await env.DB.prepare(`INSERT INTO "session" ("id", "token", "userId", "expiresAt", "createdAt", "updatedAt")
        SELECT 'stale-' || value, 'test-' || value, 'owner', ?, ?, ? FROM json_each(?)`)
        .bind(iso(now - 600_000), iso(now), iso(now), JSON.stringify(Array.from({ length: count }, (_, i) => i))).run();
}

it('reserves batches for work and probes idle queues only once during a multi-page drain', async () => {
    const now = Date.now();
    await fixture(now);
    await expiredSessions(2_001, now);
    const meter = observeSql(env.DB);
    const result = await maintainDatabase({ DB: meter.database, AVATARS: env.AVATARS }, now);
    expect(result).toMatchObject({ batches: 3, deleted: { session: 2_001 }, budgetExhausted: false });
    expect(meter.queries.filter((sql) => sql.includes('FROM "rateLimit"'))).toHaveLength(1);
    expect(meter.queries.filter((sql) => sql.startsWith('SELECT "authorizationCodeId" FROM "oauthGrantPolicy"'))).toHaveLength(0);
    expect(meter.queries).toHaveLength(8);
    const seek = meter.queries.find((sql) => sql.startsWith('DELETE FROM "session"') && sql.includes('("expiresAt", "id") >'))!;
    const steps = (await env.DB.prepare('EXPLAIN QUERY PLAN ' + seek)
        .bind(iso(now), iso(now - 600_000), 'stale-1', 1_000, iso(now)).all<{ detail: string }>()).results.map((row) => row.detail);
    expect(steps).toContainEqual(expect.stringMatching(/SEARCH session USING COVERING INDEX session_expiry_idx/));
    expect(steps).toContainEqual(expect.stringMatching(/SEARCH session USING INTEGER PRIMARY KEY/));
    expect(steps.some((step) => /SCAN session|TEMP B-TREE/.test(step))).toBe(false);
    meter.queries.length = 0;
    expect(await maintainDatabase({ DB: meter.database, AVATARS: env.AVATARS }, now))
        .toEqual({ batches: 0, deleted: {}, deferred: 0, budgetExhausted: false });
    expect(meter.queries).toHaveLength(2);
    const probe = meter.queries.find((sql) => sql.includes('maintenanceCursor'))!;
    const tables = [...probe.matchAll(/EXISTS \(SELECT 1 FROM "([^"]+)"/g)].map((match) => match[1]!);
    expect(tables).toHaveLength(16);
    const plan = await env.DB.prepare('EXPLAIN QUERY PLAN ' + probe).bind(...tables.map(() => now)).all<{ detail: string }>();
    for (const table of tables) {
        expect(plan.results.some(({ detail }) => detail.startsWith(`SEARCH ${table} USING COVERING INDEX`)), table).toBe(true);
    }
});

it('clears a burst of expired rate keys alongside sessions and preserves a concurrent renewal', async () => {
    const now = Date.now();
    await fixture(now);
    await expiredSessions(2_000, now);
    await env.DB.prepare(`INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest", "expiresAt")
        SELECT 'limit-' || value, 'key-' || value, 1, ?, ? FROM json_each(?)`)
        .bind(now - 660_000, now - 600_000, JSON.stringify(Array.from({ length: 16_001 }, (_, i) => i))).run();
    const renewal = interceptSql(env.DB, /DELETE FROM "rateLimit"/, () =>
        env.DB.prepare('UPDATE "rateLimit" SET "lastRequest" = ?, "expiresAt" = ?, "count" = 2 WHERE "id" = ?')
            .bind(now, now + 60_000, 'limit-0').run());
    const meter = observeSql(renewal.proxy);
    const result = await maintainDatabase({ DB: meter.database, AVATARS: env.AVATARS }, now);
    expect(renewal.invoked()).toBe(true);
    expect(result).toMatchObject({ budgetExhausted: false, deleted: { rateLimit: 16_000, session: 2_000 } });
    const pages = meter.queries.flatMap((sql) => /^DELETE FROM "(rateLimit|session)"/.exec(sql)?.[1] ?? []);
    expect(pages.slice(0, 4)).toEqual(['rateLimit', 'session', 'rateLimit', 'session']);
    expect((await env.DB.prepare('SELECT "id", "count" FROM "rateLimit"').all()).results).toEqual([{ id: 'limit-0', count: 2 }]);
    expect((await maintainDatabase(env, now)).batches).toBe(0);
});

it.each([
    { startupMs: 29, size: 2_500 },
    { startupMs: 30, size: 1_000 },
])('keeps the expiry and ID of the same boundary row after a $startupMs ms start', async ({ startupMs, size }) => {
    const now = Date.now(), expires = now - 600_000;
    const ids = Array.from({ length: size - 1 }, (_, i) => 'early-' + i).concat('z', 'a');
    await env.DB.prepare(`INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest", "expiresAt")
        SELECT value, value, 1, ?, ? + CASE value WHEN 'z' THEN 1 WHEN 'a' THEN 2 ELSE 0 END FROM json_each(?)`)
        .bind(expires - 60_000, expires, JSON.stringify(ids)).run();
    let elapsed = 0;
    const probe = interceptSql(env.DB, /WITH queues /, async () => { elapsed = startupMs; }, true);
    const stop = interceptSql(probe.proxy, /DELETE FROM "rateLimit"/, async () => { elapsed = 20_000; }, true);
    const first = await maintainDatabase({ DB: stop.proxy, AVATARS: env.AVATARS }, now, () => elapsed);
    expect(probe.invoked()).toBe(true);
    expect(first).toMatchObject({ batches: 1, deleted: { rateLimit: size }, budgetExhausted: true });
    expect(await env.DB.prepare('SELECT "expiresAt", "id" FROM "maintenanceCursor" WHERE "tableName" = ?').bind('rateLimit').first())
        .toEqual({ expiresAt: String(expires + 1), id: 'z' });
    expect((await maintainDatabase(env, now)).deleted.rateLimit).toBe(1);
    expect(await env.DB.prepare('SELECT "id" FROM "rateLimit"').first()).toBeNull();
});

it.each([
    { delay: 29, collected: 7_500 },
    { delay: 30, collected: 4_500 },
])('resumes at the correct rate key after a $delay ms yield between queues and a later deadline', async ({ delay, collected }) => {
    const now = Date.now(), expires = now - 600_000;
    await fixture(now);
    await expiredSessions(2_000, now);
    const ids = Array.from({ length: 8_001 }, (_, i) => 'key-' + String(i).padStart(4, '0'));
    await env.DB.prepare(`INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest", "expiresAt")
        SELECT value, value, 1, ?, ? FROM json_each(?)`)
        .bind(expires - 60_000, expires, JSON.stringify(ids)).run();
    let elapsed = 0;
    // The delay follows the first session page. The next two rate pages
    // must retain the same size even after the scheduler resumes promptly.
    const pause = vi.spyOn(scheduler, 'wait')
        .mockImplementationOnce(async () => { elapsed++; })
        .mockImplementationOnce(async () => { elapsed += delay; })
        .mockImplementationOnce(async () => { elapsed++; })
        .mockImplementationOnce(async () => { elapsed = 20_000; });
    try {
        const result = await maintainDatabase(env, now, () => elapsed);
        expect(result).toMatchObject({ batches: 5, budgetExhausted: true, deleted: { rateLimit: collected, session: 2_000 } });
        expect(pause).toHaveBeenCalledTimes(4);
        expect(await env.DB.prepare('SELECT "id" FROM "maintenanceCursor" WHERE "tableName" = ?').bind('rateLimit').first())
            .toEqual({ id: ids[collected - 1] });
    } finally { pause.mockRestore(); }
    const resumed = await maintainDatabase(env, now, () => 0);
    expect(resumed).toMatchObject({ batches: Math.ceil((ids.length - collected) / 2_500), deleted: { rateLimit: ids.length - collected } });
    expect(await env.DB.prepare('SELECT "id" FROM "rateLimit"').first()).toBeNull();
});

it('resets an exhausted cursor without requiring another queue to be active', async () => {
    const now = Date.now();
    await fixture(now);
    await env.DB.prepare(`INSERT INTO "maintenanceCursor" ("tableName", "expiresAt", "id") VALUES ('session', ?, 'z')`)
        .bind(iso(now - 400_000)).run();
    await maintainDatabase(env, now);
    await addSession('behind-cursor', now - 600_000, now);
    expect((await maintainDatabase(env, now)).deleted.session).toBe(1);
});

it('gives grants a turn between full credential pages and stops at the shared batch limit', async () => {
    const now = Date.now();
    await fixture(now);
    await expiredSessions(18_001, now);
    await env.DB.prepare(`INSERT INTO "oauthGrantPolicy" ("authorizationCodeId", "userId", "clientId", "originalSessionId", "gcAfter")
        SELECT 'policy-' || value, 'owner', 'client', 'missing', ? FROM json_each(?)`)
        .bind(iso(now - 600_000), JSON.stringify(Array.from({ length: 501 }, (_, i) => i))).run();
    const result = await maintainDatabase(env, now);
    expect(result).toMatchObject({ batches: 20, budgetExhausted: true, deleted: { session: 18_000, oauthGrantPolicy: 501 } });
    expect((await maintainDatabase(env, now)).deleted.session).toBe(1);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM "session"').first('n')).toBe(1);
});

it('yields between backlogged pages and rechecks the deadline before the next read', async () => {
    const now = Date.now();
    await fixture(now);
    await expiredSessions(1_001, now);
    const meter = observeSql(env.DB);
    let elapsed = 0;
    const pause = vi.spyOn(scheduler, 'wait').mockImplementation(async () => { elapsed = 20_001; });
    try {
        const first = await maintainDatabase({ DB: meter.database, AVATARS: env.AVATARS }, now, () => elapsed);
        expect(first).toMatchObject({ batches: 1, deleted: { session: 1_000 }, budgetExhausted: true });
        const pages = meter.queries.filter((sql) => sql.includes('INSERT INTO "maintenanceCursor"') && sql.includes('FROM "session"'));
        expect(pages).toHaveLength(1);
        expect(meter.queries.filter((sql) => sql.startsWith('DELETE FROM "session"'))).toHaveLength(1);
        expect(meter.queries).toHaveLength(4); // account job, queue probe, cursor and guarded delete
        expect((await maintainDatabase(env, now)).deleted.session).toBe(1);
        expect(pause).toHaveBeenCalledTimes(1);
    } finally { pause.mockRestore(); }
});

it.each([1_001, 1_002])('excludes a session renewed before the atomic page of %i candidates', async (count) => {
    const now = Date.now();
    await fixture(now);
    await expiredSessions(count, now);
    let elapsed = 0;
    const renewal = interceptSql(env.DB, /DELETE FROM "session"/, () =>
        env.DB.prepare('UPDATE "session" SET "expiresAt" = ? WHERE "id" = ?').bind(iso(now + 60_000), 'stale-0').run());
    const deadline = interceptSql(renewal.proxy, /DELETE FROM "session"/, async () => { elapsed = 20_001; }, true);
    const first = await maintainDatabase({ DB: deadline.proxy, AVATARS: env.AVATARS }, now, () => elapsed);
    // Renewal now precedes both the cursor read and the deletion in one
    // transaction. The page can use its last slot for the next expired session.
    expect(renewal.invoked()).toBe(true);
    expect(first).toMatchObject({ batches: 1, deleted: { session: 1_000 }, budgetExhausted: true });
    const saved = await env.DB.prepare('SELECT "id" FROM "maintenanceCursor" WHERE "tableName" = ?').bind('session').first('id');
    if (count === 1_002) {
        const ordered = Array.from({ length: count - 1 }, (_, i) => 'stale-' + (i + 1)).sort();
        expect(saved).toBe(ordered[999]);
        expect((await maintainDatabase(env, now)).deleted.session).toBe(1);
    } else {
        expect(saved).toBeNull();
        expect((await maintainDatabase(env, now)).batches).toBe(0);
    }
    expect((await env.DB.prepare('SELECT "id" FROM "session" ORDER BY "id"').all()).results).toEqual([{ id: 'origin' }, { id: 'stale-0' }]);
});

it('rolls back the cursor if a page deletion fails and retries all candidates', async () => {
    const now = Date.now();
    await fixture(now);
    await expiredSessions(1_001, now);
    await env.DB.prepare(`CREATE TRIGGER "test_abort_session" BEFORE DELETE ON "session"
        WHEN OLD."id" = 'stale-100' BEGIN SELECT RAISE(ABORT, 'TEST_DELETE_FAILED'); END`).run();
    await expect(maintainDatabase(env, now)).rejects.toThrow('TEST_DELETE_FAILED');
    expect(await env.DB.prepare('SELECT "id" FROM "maintenanceCursor" WHERE "tableName" = ?').bind('session').first()).toBeNull();
    expect(await env.DB.prepare('SELECT count(*) n FROM "session"').first('n')).toBe(1_002);
    await env.DB.prepare('DROP TRIGGER "test_abort_session"').run();
    expect((await maintainDatabase(env, now)).deleted.session).toBe(1_001);
});
