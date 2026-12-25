import { copyFile, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';

const checksumConcurrency = 8;

async function checksum(file) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}

/** Verify before copying a stopped instance into an isolated restore directory. */
export async function verifyLocalSnapshot(destination) {
    const root = await realpath(destination);
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    if (manifest.format !== 1 || !Array.isArray(manifest.files) || !manifest.files.length) throw new Error('Unsupported or empty snapshot.');
    for (const file of manifest.files) {
        if (typeof file !== 'string' || isAbsolute(file) || file.includes('\\') || file.split('/').some((part) => part === '..' || !part)) throw new Error('Invalid snapshot path.');
        const target = await realpath(join(root, file));
        const position = relative(root, target);
        if (isAbsolute(position) || position.startsWith('..')) throw new Error('Snapshot path escapes its directory.');
        if (await checksum(target) !== manifest.sha256?.[file]) throw new Error(`Snapshot checksum mismatch: ${file}`);
        if (file.endsWith('.sqlite')) {
            const database = new DatabaseSync(target, { readOnly: true });
            try {
                if (database.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok'
                    || database.prepare('PRAGMA foreign_key_check').all().length) throw new Error(`Snapshot database integrity failed: ${file}`);
            } finally { database.close(); }
        }
    }
    return { files: manifest.files.length, integrity: 'ok' };
}

async function listStateFiles(directory) {
    try { return await readdir(directory, { recursive: true }); }
    catch (error) {
        // A store may not exist yet. Losing part of a store during backup must fail the snapshot.
        if (error.code === 'ENOENT' && error.path === directory) return [];
        throw error;
    }
}

async function backupDatabase(sourceFile, target, store) {
    const source = new DatabaseSync(sourceFile, { readOnly: true });
    try { await backup(source, target); } finally { source.close(); }
    const check = new DatabaseSync(target, { readOnly: true });
    try {
        if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') {
            throw new Error(store === 'r2' ? 'R2 snapshot integrity failed.' : 'Snapshot integrity failed.');
        }
    } finally { check.close(); }
}

export async function snapshotLocal(root, output, stateRoot, allowEmpty = false) {
    const settings = JSON.parse(await readFile(join(root, 'wrangler.local.jsonc'), 'utf8'));
    const binding = settings.d1_databases?.find((value) => value.binding === 'DB');
    if (settings.vars?.APP_ENV !== 'development' || binding?.remote !== false || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(settings.vars.AUTH_URL).hostname)) throw new Error('Local snapshots require explicit development bindings.');
    if (settings.r2_buckets?.some((bucket) => bucket.remote !== false)) throw new Error('Local snapshots require explicit local R2 bindings.');
    const destination = resolve(output ?? join(root, 'work/backups', new Date().toISOString().replaceAll(':', '-')));
    await mkdir(destination, { recursive: true });
    const state = join(stateRoot ?? join(root, '.cloudflare/development'), 'v3');
    const files = [];
    // R2 includes SQLite metadata and blobs. Back up the databases, never their WAL files.
    for (const store of ['d1', 'r2']) {
        const directory = join(state, store);
        for (const file of await listStateFiles(directory)) {
            const source = join(directory, file);
            const sqlite = file.endsWith('.sqlite');
            if (store === 'd1' && !sqlite) continue;
            if (store === 'r2' && (/-(wal|shm)$/.test(file) || !(await stat(source)).isFile())) continue;
            const target = join(destination, store, file);
            await mkdir(dirname(target), { recursive: true });
            if (sqlite) await backupDatabase(source, target, store);
            else await copyFile(source, target);
            files.push(`${store}/${file.replaceAll('\\', '/')}`);
        }
    }
    for (const file of ['.dev.vars', 'work/local-preview-accounts.json', 'work/local-expanded-preview-accounts.json']) {
        try {
            await mkdir(dirname(join(destination, file)), { recursive: true });
            await copyFile(join(root, file), join(destination, file));
            files.push(file);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    await writeFile(join(destination, '.gitignore'), '*\n');
    if (!files.some((file) => file.startsWith('d1/'))) {
        if (allowEmpty) return { destination, files: 0, integrity: 'empty' };
        throw new Error('No local database to snapshot.');
    }
    // A media bucket can contain far more objects than the process can open at once.
    const sha256 = Object.create(null);
    for (let offset = 0; offset < files.length; offset += checksumConcurrency) {
        const batch = files.slice(offset, offset + checksumConcurrency);
        const digests = await Promise.all(batch.map((file) => checksum(join(destination, file))));
        batch.forEach((file, index) => { sha256[file] = digests[index]; });
    }
    await writeFile(join(destination, 'manifest.json'), JSON.stringify({ format: 1, createdAt: new Date().toISOString(), databaseId: binding.database_id, files, sha256 }, null, 2));
    await verifyLocalSnapshot(destination);
    return { destination, files: files.length, integrity: 'ok' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    console.log(JSON.stringify(await snapshotLocal(root, process.argv[2])));
}
