interface ExpiryPosition { expiresAt: string; id: string }
interface ExpiryCursor extends ExpiryPosition { name: string; due: number }

export interface ExpiryQueue {
    table: 'rateLimit' | 'emailChallenge' | 'socialFlow' | 'securityProof' | 'browserAuthFlow' | 'auditLog'
        | 'accountDeletion' | 'browserAccount' | 'verification' | 'oauthAccessToken' | 'oauthRefreshToken' | 'session' | 'businessEvent';
    cutoff: string | number;
    guard?: string;
    size?: number;
}

type QueueProbe = Pick<ExpiryQueue, 'table' | 'cutoff'>
    | { table: 'userAvatar' | 'brandLogo' | 'socialIcon'; cutoff: number; column: 'deleteAfter' }
    | { table: 'oauthGrantPolicy'; cutoff: string; column: 'gcAfter' }
    | { table: 'webhookAttempt' | 'webhookDelivery'; cutoff: number };

/** One indexed existence check per queue. Stored positions need a turn to rewind even at EOF. */
export async function expiryPositions(db: D1Database, queues: QueueProbe[], prefix: '' | 'webhook-history:' = '') {
    const probes = queues.map((queue) =>
        `('${queue.table}', EXISTS (SELECT 1 FROM "${queue.table}" WHERE "${'column' in queue ? queue.column : 'expiresAt'}" <= ?))`);
    const ready = await db.prepare(`WITH queues ("tableName", due) AS (VALUES ${probes.join(', ')})
        SELECT q."tableName", q.due, coalesce(c."expiresAt", '') AS "expiresAt", coalesce(c."id", '') AS "id"
        FROM queues q LEFT JOIN "maintenanceCursor" c ON c."tableName" = '${prefix}' || q."tableName"
        WHERE q.due OR c."id" <> ''`)
        .bind(...queues.map(({ cutoff }) => cutoff)).all<ExpiryPosition & { tableName: string; due: number }>();
    return new Map(ready.results.map(({ tableName, ...row }) => [tableName, { ...row, name: prefix + tableName }]));
}

/** Keep candidate IDs inside D1. Both statements use the same starting key and transaction. */
export async function collectExpiryPage(db: D1Database, queue: ExpiryQueue, cursor: ExpiryCursor) {
    const { table, cutoff, guard = '', size = 500 } = queue;
    const values: (string | number)[] = [cutoff];
    if (cursor.id) values.push(typeof cutoff === 'number' ? Number(cursor.expiresAt) : cursor.expiresAt, cursor.id);
    const scan = `FROM "${table}" WHERE "expiresAt" <= ?
        ${cursor.id ? 'AND ("expiresAt", "id") > (?, ?)' : ''} ORDER BY "expiresAt", "id"`;
    // The offset is fixed within one indexed page. Of the last candidate and
    // the lookahead, save only the first, and only if both rows exist.
    const advance = db.prepare(`WITH edge AS (
            SELECT "expiresAt", "id" ${scan} LIMIT 2 OFFSET ?
        )
        INSERT INTO "maintenanceCursor" ("tableName", "expiresAt", "id")
        SELECT ?, coalesce(e."expiresAt", ''), coalesce(e."id", '')
        FROM (SELECT count(*) = 2 AS more FROM edge) LEFT JOIN edge e ON more
        WHERE more OR ?
        ORDER BY e."expiresAt", e."id" LIMIT 1
        ON CONFLICT ("tableName") DO UPDATE SET "expiresAt" = excluded."expiresAt", "id" = excluded."id"
        RETURNING "expiresAt", "id"`)
        .bind(...values, size - 1, cursor.name, Number(!!cursor.id));
    // Limit before checking references. A fully protected page must still
    // advance, and a failure must roll back its cursor along with the delete.
    const remove = db.prepare(`DELETE FROM "${table}" WHERE rowid IN (
            SELECT rowid ${scan} LIMIT ?
        ) AND "expiresAt" <= ? ${guard}`).bind(...values, size, cutoff);
    const [position, deleted] = await db.batch<ExpiryPosition>([advance, remove]);
    const next = position!.results[0];
    if (next) Object.assign(cursor, next);
    return { hasMore: !!next?.id, deleted: deleted!.meta.changes };
}
