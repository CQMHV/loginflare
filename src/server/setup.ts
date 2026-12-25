import { hashPassword } from 'better-auth/crypto';
import { APIError, isAPIError } from 'better-auth/api';
import { z } from 'zod';
import { validateConfig, type Env } from './config';
import { sendInstallationMail } from './mail';
import { readBoundedBytes } from './bounded-body';
import { publicBranding, readBranding } from './branding-settings';

export const setupPage = /^\/(?:(?:en-us|zh-cn)\/)?setup\/?$/;
const materialKey = 'installation.json';
const cooldown = 60_000;
const linkLifetime = 20 * 60_000;

type Installation = {
    instanceId: string; origin: string; adminEmail: string; zoneName: string;
    fingerprint: string; completedAt: number | null;
    invitationHash: string | null; invitationExpiresAt: number | null;
};
const materialSchema = z.object({
    instanceId: z.uuid(), origin: z.string(), emailFrom: z.email(),
    authSecret: z.string().regex(/^[0-9a-f]{96}$/), adminDigest: z.string().regex(/^[0-9a-f]{64}$/),
    siteKey: z.string().min(1), turnstileSecret: z.string().min(1),
}).strict();
type Material = z.infer<typeof materialSchema>;
const localeSchema = z.enum(['en-US', 'zh-CN']).default('en-US');
const inviteSchema = z.object({ locale: localeSchema }).strict();
const claimSchema = z.object({
    token: z.string().regex(/^[0-9a-f]{64}$/),
    username: z.string().regex(/^[a-zA-Z0-9_.]{3,30}$/).transform((value) => value.toLowerCase()),
    password: z.string().min(8).max(128), locale: localeSchema,
}).strict();

class SetupError extends Error {
    constructor(readonly code: string, readonly status = 409) { super(code); }
}

function random(bytes: number) {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
async function digest(value: string) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function json(value: unknown, status = 200, headers?: HeadersInit) {
    return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}
function sender(row: Installation) { return `noreply@notify.${row.zoneName}`; }

export function readInstallation(db: D1Database) {
    return db.prepare(`SELECT instanceId, origin, adminEmail, zoneName, fingerprint,
        invitationHash, invitationExpiresAt, completedAt FROM lfInstallation WHERE id = 1`).first<Installation>();
}

async function loadMaterial(env: Env, row: Installation) {
    const object = await env.PRIVATE?.get(materialKey);
    if (!object) throw new SetupError('INSTANCE_KEYS_MISSING', 503);
    const bytes = await readBoundedBytes(object.body, 16_384);
    if (!bytes) throw new SetupError('INSTANCE_KEYS_MISMATCH', 503);
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (row.fingerprint !== await digest(source)) throw new SetupError('INSTANCE_KEYS_MISMATCH', 503);
    return materialSchema.parse(JSON.parse(source));
}

// Cache only validated data. An unfinished R2 read belongs to its own request.
const materialCache = new WeakMap<R2Bucket, { fingerprint: string; until: number; value: Material }>();
export async function instanceEnv(env: Env, row: Installation, fresh = false): Promise<Env> {
    if (env.LOGINFLARE_INSTANCE_ID !== row.instanceId) throw new SetupError('INSTANCE_KEYS_MISMATCH', 503);
    if (!row.fingerprint || !env.PRIVATE) throw new SetupError('INSTANCE_KEYS_MISSING', 503);
    const current = materialCache.get(env.PRIVATE);
    const cached = !fresh && current?.fingerprint === row.fingerprint && current.until > Date.now();
    if (!cached) materialCache.delete(env.PRIVATE);
    const keys = cached ? current.value : await loadMaterial(env, row);
    if (keys.instanceId !== row.instanceId || keys.origin !== row.origin || keys.emailFrom !== sender(row)
        || (!row.completedAt && keys.adminDigest !== await digest(JSON.stringify([row.instanceId, row.adminEmail])))) {
        throw new SetupError('INSTANCE_KEYS_MISMATCH', 503);
    }
    const configured = { ...env, AUTH_URL: row.origin, EMAIL_FROM: keys.emailFrom, BETTER_AUTH_SECRET: keys.authSecret,
        TURNSTILE_SITE_KEY: keys.siteKey, TURNSTILE_SECRET_KEY: keys.turnstileSecret };
    validateConfig(configured);
    if (!cached) materialCache.set(env.PRIVATE, { fingerprint: row.fingerprint, until: Date.now() + 30_000, value: keys });
    return configured;
}

async function readBody(request: Request) {
    if (request.headers.get('Content-Type')?.split(';')[0]?.trim() !== 'application/json' || !request.body) throw new SetupError('INVALID_INPUT', 400);
    try {
        const bytes = await readBoundedBytes(request.body, 4096);
        if (!bytes) throw new SetupError('INVALID_INPUT', 400);
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch { throw new SetupError('INVALID_INPUT', 400); }
}

async function invite(env: Env, row: Installation, locale: z.infer<typeof localeSchema>) {
    const now = Date.now(), token = random(32), proof = await digest(token);
    const reserved = await env.DB.prepare(`UPDATE lfInstallation SET invitationHash = ?, invitationExpiresAt = ?, lastInvitationAt = ?
        WHERE id = 1 AND instanceId = ? AND adminEmail = ? AND completedAt IS NULL AND lastInvitationAt <= ?
        AND (invitationExpiresAt IS NULL OR invitationExpiresAt <= ?) RETURNING id`)
        .bind(proof, now + linkLifetime, now, row.instanceId, row.adminEmail, now - cooldown, now).first();
    if (!reserved) {
        // Preserve a live invitation, but do not report success after delivery failed.
        const latest = await env.DB.prepare(`SELECT invitationHash, invitationExpiresAt, lastInvitationAt
            FROM lfInstallation WHERE id = 1 AND completedAt IS NULL`)
            .first<{ invitationHash: string | null; invitationExpiresAt: number | null; lastInvitationAt: number }>();
        if (!latest) throw new SetupError('NOT_FOUND', 404);
        if (latest.invitationHash && (latest.invitationExpiresAt ?? 0) > Date.now()) return;
        const retryAfter = Math.max(1, Math.ceil((latest.lastInvitationAt + cooldown - Date.now()) / 1000));
        throw new APIError('TOO_MANY_REQUESTS', { code: 'TOO_MANY_REQUESTS', retryAfter });
    }
    try {
        await sendInstallationMail(env, row.adminEmail, token, locale);
    } catch (error) {
        await env.DB.prepare(`UPDATE lfInstallation SET invitationHash = NULL, invitationExpiresAt = NULL
            WHERE id = 1 AND invitationHash = ? AND completedAt IS NULL`).bind(proof).run();
        if (isAPIError(error) && error.statusCode === 429) throw error;
        throw new SetupError('EMAIL_DELIVERY_FAILED', 503);
    }
}

async function claim(env: Env, row: Installation, value: z.infer<typeof claimSchema>) {
    const proof = await digest(value.token);
    if (row.invitationHash !== proof || (row.invitationExpiresAt ?? 0) <= Date.now()) throw new SetupError('INVALID_OR_EXPIRED_LINK', 400);
    const password = await hashPassword(value.password);
    const id = crypto.randomUUID(), now = Date.now(), date = new Date(now).toISOString();
    const results = await env.DB.batch([
        env.DB.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, role, banned, locale, username)
            SELECT ?, ?, adminEmail, 1, ?, ?, 'admin', 0, ?, ? FROM lfInstallation
            WHERE id = 1 AND instanceId = ? AND adminEmail = ? AND completedAt IS NULL AND invitationHash = ? AND invitationExpiresAt > ?
            AND NOT EXISTS (SELECT 1 FROM "user") RETURNING id`)
            .bind(id, value.username, date, date, value.locale, value.username, row.instanceId, row.adminEmail, proof, now),
        env.DB.prepare(`INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt)
            SELECT ?, id, 'credential', id, ?, ?, ? FROM "user" WHERE id = ?`).bind(crypto.randomUUID(), password, date, date, id),
        env.DB.prepare(`UPDATE lfInstallation SET completedAt = ?, invitationHash = NULL, invitationExpiresAt = NULL
            WHERE id = 1 AND EXISTS (SELECT 1 FROM account WHERE userId = ? AND providerId = 'credential')`).bind(now, id),
    ]);
    if (!results[0]?.results.length) throw new SetupError('INVALID_OR_EXPIRED_LINK', 400);
}

export async function handleSetup(request: Request, env: Env, row: Installation | null): Promise<Response> {
    const url = new URL(request.url), path = url.pathname;
    try {
        if (!row) throw new SetupError('INSTALLATION_UNAVAILABLE', 503);
        if (path === '/api/setup/status' && request.method === 'GET') {
            if (!row.completedAt) await instanceEnv(env, row, true);
            const { name, logoUrl } = publicBranding(await readBranding(env.DB), env);
            return json({ canonical: url.origin === row.origin, branding: { name, logoUrl },
                publicUrl: row.origin, completed: Boolean(row.completedAt) });
        }
        if (request.method !== 'POST' || request.headers.get('Origin') !== url.origin || row.completedAt || url.origin !== row.origin) {
            return json({ code: 'NOT_FOUND' }, 404);
        }
        if (path === '/api/setup/invite') {
            const input = inviteSchema.safeParse(await readBody(request));
            if (!input.success) throw new SetupError('INVALID_INPUT', 400);
            await invite(await instanceEnv(env, row), row, input.data.locale);
            return json({}, 202);
        }
        if (path === '/api/setup/claim') {
            const input = claimSchema.safeParse(await readBody(request));
            if (!input.success) throw new SetupError('INVALID_INPUT', 400);
            await claim(await instanceEnv(env, row), row, input.data);
            return json({});
        }
        return json({ code: 'NOT_FOUND' }, 404);
    } catch (error) {
        if (error instanceof SetupError) return json({ code: error.code }, error.status);
        if (isAPIError(error) && error.statusCode === 429) return json({ code: 'TOO_MANY_REQUESTS' }, 429, { 'Retry-After': String(error.body?.retryAfter ?? 60) });
        return json({ code: 'INSTALLATION_UNAVAILABLE' }, 503);
    }
}
