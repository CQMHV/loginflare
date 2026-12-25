import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { snapshotLocal, verifyLocalSnapshot } from './local-snapshot.mjs';

test('allows absent R2 storage but fails if an enumerated object disappears before stat or copy', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'loginflare-backup-race-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await writeFile(join(root, 'wrangler.local.jsonc'), JSON.stringify({ vars: { APP_ENV: 'development', AUTH_URL: 'http://localhost:5173' },
        d1_databases: [{ binding: 'DB', remote: false, database_id: 'fixture' }], r2_buckets: [{ remote: false }] }));
    const state = join(root, '.cloudflare/development/v3');
    await mkdir(join(state, 'd1'), { recursive: true });
    const db = new DatabaseSync(join(state, 'd1/db.sqlite'));
    db.exec('CREATE TABLE fixture (id TEXT PRIMARY KEY)');
    db.close();
    assert.equal((await snapshotLocal(root, join(root, 'initial'))).files, 1);
    await mkdir(join(state, 'r2'));
    const object = join(state, 'r2/media');
    for (const operation of ['stat', 'copyFile']) {
        await writeFile(object, 'media');
        const original = fs[operation];
        const mock = t.mock.method(fs, operation, async (source, ...args) => {
            if (source === object) await fs.unlink(object);
            return original(source, ...args);
        });
        syncBuiltinESMExports();
        try {
            const output = join(root, `interrupted-${operation}`);
            await assert.rejects(snapshotLocal(root, output), { code: 'ENOENT', path: object });
            await assert.rejects(readFile(join(output, 'manifest.json')), { code: 'ENOENT' });
        } finally {
            mock.mock.restore();
            syncBuiltinESMExports();
        }
    }
});

test('verifies database, private R2 material and credentials and detects tampering', async () => {
    const root = await mkdtemp(join(tmpdir(), 'loginflare-snapshot-'));
    try {
        await writeFile(join(root, 'wrangler.local.jsonc'), JSON.stringify({ vars: { APP_ENV: 'development', AUTH_URL: 'http://localhost:5173' },
            d1_databases: [{ binding: 'DB', remote: false, database_id: 'fixture' }], r2_buckets: [{ remote: false }] }));
        await mkdir(join(root, '.cloudflare/development/v3/d1'), { recursive: true });
        await mkdir(join(root, '.cloudflare/development/v3/r2/PRIVATE'), { recursive: true });
        const db = new DatabaseSync(join(root, '.cloudflare/development/v3/d1/db.sqlite'));
        db.exec('CREATE TABLE fixture (id TEXT PRIMARY KEY); INSERT INTO fixture VALUES (\'account\')');
        db.close();
        await writeFile(join(root, '.cloudflare/development/v3/r2/PRIVATE/installation.json'), 'private-material');
        const media = Array.from({ length: 19 }, (_, index) => `avatar-${index}.webp`);
        const directory = join(root, '.cloudflare/development/v3/r2/AVATARS');
        await mkdir(directory);
        for (const name of media) await writeFile(join(directory, name), name);
        await writeFile(join(root, '.dev.vars'), 'private-secret');
        const snapshot = await snapshotLocal(root);
        assert.equal((await verifyLocalSnapshot(snapshot.destination)).integrity, 'ok');
        const manifest = JSON.parse(await readFile(join(snapshot.destination, 'manifest.json'), 'utf8'));
        assert.ok(manifest.sha256['r2/PRIVATE/installation.json']);
        assert.deepEqual(Object.keys(manifest.sha256), manifest.files);
        for (const name of media) {
            assert.equal(manifest.sha256[`r2/AVATARS/${name}`], createHash('sha256').update(name).digest('hex'));
        }
        await writeFile(join(snapshot.destination, '.dev.vars'), 'changed');
        await assert.rejects(verifyLocalSnapshot(snapshot.destination), /checksum mismatch/);
        manifest.files = ['../outside'];
        await writeFile(join(snapshot.destination, 'manifest.json'), JSON.stringify(manifest));
        await assert.rejects(verifyLocalSnapshot(snapshot.destination), /Invalid snapshot path/);
    } finally { await rm(root, { recursive: true, force: true }); }
});
