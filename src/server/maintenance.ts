import type { Env } from './config';
import { collectAccountDeletions } from './account-deletion';
import { collectExpiryPage, expiryPositions, type ExpiryQueue } from './expiry-page';

const batchSize = 500;
const credentialBatchSize = 1_000;
const slowMaintenanceDelayMs = 30;
const maximumBatches = 20;
const maximumDuration = 20_000;
const safetyBuffer = 5 * 60_000;

interface MediaQueue {
    table: 'userAvatar' | 'brandLogo' | 'socialIcon';
    column: 'deleteAfter';
    cutoff: number;
    prefix: string;
    reference: string;
}

export interface MaintenanceResult {
    batches: number;
    deleted: Record<string, number>;
    deferred: number;
    budgetExhausted: boolean;
}

/** Credentials expire on use. Collection has separate, bounded work and seek state. */
export async function maintainDatabase(env: Pick<Env, 'DB' | 'AVATARS'>, now = Date.now(), clock = Date.now): Promise<MaintenanceResult> {
    const started = clock();
    const cutoff = now - safetyBuffer;
    const cutoffIso = new Date(cutoff).toISOString();
    const nowIso = new Date(now).toISOString();
    const result: MaintenanceResult = { batches: 0, deleted: {}, deferred: 0, budgetExhausted: false };
    const rateLimits: ExpiryQueue = { table: 'rateLimit', cutoff, size: 2_500 };
    // Rate keys have no dependent rows. Start with larger pages, then keep
    // writes small for the rest of this run if startup or a yield was slow.
    const reduceRateBatchIfDelayed = (since: number) => {
        if (clock() - since >= slowMaintenanceDelayMs) rateLimits.size = 1_000;
    };
    const canContinue = () => result.batches < maximumBatches && clock() - started < maximumDuration;
    const finishBatch = async (hasMore: boolean) => {
        result.batches++;
        // Give foreground requests a turn between backlogged pages. The next read
        // always rechecks the deadline, including time spent waiting.
        if (hasMore && canContinue()) {
            const beforeYield = clock();
            await scheduler.wait(1);
            reduceRateBatchIfDelayed(beforeYield);
        }
    };
    if (!canContinue()) return { ...result, budgetExhausted: true };
    await collectAccountDeletions(env, {
        // Leave a batch for every expiry class and grant-policy collection;
        // a long deletion queue must not starve ordinary credential expiry.
        available: () => result.batches < 4 && clock() - started < maximumDuration / 2,
        used: (count) => { result.batches += count; },
    }, now);
    if (!canContinue()) return { ...result, budgetExhausted: true };
    const tasks: (ExpiryQueue | MediaQueue)[] = [
        rateLimits,
        { table: 'emailChallenge', cutoff },
        { table: 'socialFlow', cutoff },
        { table: 'securityProof', cutoff },
        { table: 'browserAuthFlow', cutoff },
        { table: 'auditLog', cutoff },
        { table: 'accountDeletion', cutoff, guard: 'AND "status" = \'complete\'' },
        { table: 'browserAccount', cutoff, guard: 'AND ("sessionId" IS NULL OR NOT EXISTS (SELECT 1 FROM "session" s WHERE s."id" = "browserAccount"."sessionId" AND s."expiresAt" > strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\')))' },
        { table: 'verification', cutoff: cutoffIso },
        { table: 'userAvatar', cutoff, column: 'deleteAfter', prefix: '',
            reference: 'EXISTS (SELECT 1 FROM "user" u WHERE u."id" = "userAvatar"."userId" AND u."image" = "userAvatar"."url")' },
        { table: 'brandLogo', cutoff, column: 'deleteAfter', prefix: 'branding/',
            reference: 'EXISTS (SELECT 1 FROM "siteBranding" b WHERE b."logoId" = "brandLogo"."id")' },
        { table: 'socialIcon', cutoff, column: 'deleteAfter', prefix: 'social-icons/',
            reference: 'EXISTS (SELECT 1 FROM "socialConnection" c WHERE c."iconId" = "socialIcon"."id")' },
        { table: 'oauthAccessToken', cutoff: cutoffIso, size: credentialBatchSize },
        { table: 'oauthRefreshToken', cutoff: cutoffIso, size: credentialBatchSize, guard: 'AND NOT EXISTS (SELECT 1 FROM "oauthAccessToken" a WHERE a."refreshId" = "oauthRefreshToken"."id")' },
        { table: 'session', cutoff: cutoffIso, size: credentialBatchSize, guard: `AND NOT EXISTS (SELECT 1 FROM "oauthAccessToken" a WHERE a."sessionId" = "session"."id")
            AND NOT EXISTS (SELECT 1 FROM "oauthRefreshToken" r WHERE r."sessionId" = "session"."id")` },
    ];
    const positions = await expiryPositions(env.DB, [...tasks, { table: 'oauthGrantPolicy', column: 'gcAfter', cutoff: cutoffIso }]);
    if (positions.has(rateLimits.table)) reduceRateBatchIfDelayed(started);
    // One page per active queue per round. A drained queue waits for the next scheduled run.
    let pending = tasks.filter(({ table }) => positions.has(table));
    let grantsPending = positions.has('oauthGrantPolicy');
    while ((pending.length || grantsPending) && canContinue()) {
        const remaining: typeof tasks = [];
        for (const task of pending) {
            if (!canContinue()) break;
            const position = positions.get(task.table)!;
            if (!('reference' in task)) {
                const { hasMore, deleted } = await collectExpiryPage(env.DB, task, position);
                result.deleted[task.table] = (result.deleted[task.table] ?? 0) + deleted;
                if (hasMore) remaining.push(task);
                await finishBatch(hasMore);
                continue;
            }
            // Media must first be removed from R2. Keep the selected IDs for the
            // conditional D1 delete so a replacement cannot be swept into this page.
            const { column, reference } = task;
            const values: (string | number)[] = [task.cutoff];
            if (position.id) values.push(Number(position.expiresAt), position.id);
            values.push(batchSize + 1);
            const rows = await env.DB.prepare(`SELECT "id", "${column}" AS "expiresAt", ${reference} AS "referenced"
                FROM "${task.table}" WHERE "${column}" <= ?
                ${position.id ? `AND ("${column}", "id") > (?, ?)` : ''} ORDER BY "${column}", "id" LIMIT ?`)
                .bind(...values).all<{ id: string; expiresAt: number; referenced: number }>();
            // Empty tables need neither a cursor write nor a batch reservation.
            // Reserve the bounded write budget for actual collection progress.
            if (!rows.results.length && !position.id) continue;
            if (!canContinue()) break;
            const hasMore = rows.results.length > batchSize;
            if (hasMore) rows.results.pop();
            const obsolete = rows.results.filter((row) => !row.referenced).map((row) => task.prefix + row.id);
            if (obsolete.length) await env.AVATARS.delete(obsolete);
            const statements: D1PreparedStatement[] = [];
            if (rows.results.length) {
                // Bind the bounded page as one value, keeping expiry and reference checks at deletion time.
                const ids = JSON.stringify(rows.results.map((row) => row.id));
                statements.push(env.DB.prepare(`DELETE FROM "${task.table}" WHERE "id" IN (SELECT value FROM json_each(?)) AND "${column}" <= ? AND NOT ${reference}`)
                    .bind(ids, task.cutoff));
            }
            // Never advance over the lookahead row. Reset a completed scan in the same batch.
            const last = hasMore ? rows.results.at(-1) : undefined;
            const next = { expiresAt: last ? String(last.expiresAt) : '', id: last?.id ?? '' };
            if (hasMore || position.id) {
                statements.push(env.DB.prepare(`INSERT INTO "maintenanceCursor" ("tableName", "expiresAt", "id") VALUES (?, ?, ?)
                    ON CONFLICT ("tableName") DO UPDATE SET "expiresAt" = excluded."expiresAt", "id" = excluded."id"`)
                    .bind(position.name, next.expiresAt, next.id));
            }
            if (!canContinue()) break;
            const changes = await env.DB.batch(statements);
            Object.assign(position, next);
            result.deleted[task.table] = (result.deleted[task.table] ?? 0) + (rows.results.length ? changes[0]!.meta.changes : 0);
            if (hasMore) remaining.push(task);
            await finishBatch(hasMore);
        }
        pending = remaining;
        if (!grantsPending) continue;
        if (!canContinue()) break;
        const grants = await env.DB.prepare('SELECT "authorizationCodeId" FROM "oauthGrantPolicy" WHERE "gcAfter" <= ? ORDER BY "gcAfter", "authorizationCodeId" LIMIT ?')
            .bind(cutoffIso, batchSize + 1).all<{ authorizationCodeId: string }>();
        if (!canContinue()) break;
        grantsPending = grants.results.length > batchSize;
        if (grantsPending) grants.results.pop();
        if (grants.results.length) {
            const ids = JSON.stringify(grants.results.map((row) => row.authorizationCodeId));
            const remove = env.DB.prepare(`DELETE FROM "oauthGrantPolicy" WHERE "authorizationCodeId" IN (SELECT value FROM json_each(?))
                AND NOT EXISTS (SELECT 1 FROM "oauthAccessToken" a WHERE a."authorizationCodeId" = "oauthGrantPolicy"."authorizationCodeId")
                AND NOT EXISTS (SELECT 1 FROM "oauthRefreshToken" r WHERE r."authorizationCodeId" = "oauthGrantPolicy"."authorizationCodeId")
                AND NOT EXISTS (SELECT 1 FROM "session" s WHERE s."id" = "oauthGrantPolicy"."originalSessionId" AND s."expiresAt" > ?)`)
                .bind(ids, cutoffIso);
            const defer = env.DB.prepare(`UPDATE "oauthGrantPolicy" SET "gcAfter" = max(?,
                coalesce((SELECT "expiresAt" FROM "oauthAccessToken" a WHERE a."authorizationCodeId" = "oauthGrantPolicy"."authorizationCodeId" ORDER BY "expiresAt" DESC LIMIT 1), ?),
                coalesce((SELECT "expiresAt" FROM "oauthRefreshToken" r WHERE r."authorizationCodeId" = "oauthGrantPolicy"."authorizationCodeId" ORDER BY "expiresAt" DESC LIMIT 1), ?),
                coalesce((SELECT "expiresAt" FROM "session" s WHERE s."id" = "oauthGrantPolicy"."originalSessionId"), ?))
                WHERE "authorizationCodeId" IN (SELECT value FROM json_each(?))`).bind(nowIso, cutoffIso, cutoffIso, cutoffIso, ids);
            const [removed, deferred] = await env.DB.batch([remove, defer]);
            result.deleted.oauthGrantPolicy = (result.deleted.oauthGrantPolicy ?? 0) + removed!.meta.changes;
            result.deferred += deferred!.meta.changes;
            await finishBatch(grantsPending);
        }
    }
    result.budgetExhausted = !canContinue();
    return result;
}
