import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { installerName, installerPlatforms } from '../src/shared/releases.ts';
import { artifact, checksums } from './artifacts.mjs';
import { digest, unpack } from './installer/payload.mjs';
import { checkRelease, collectFiles, main as pack } from './pack-release.mjs';
import { loadRelease, sourceCommit } from './release-manifest.mjs';

function directory(t) {
    const root = mkdtempSync(join(tmpdir(), 'lf-package-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    return root;
}

const { manifest, bundle, online } = loadRelease(process.cwd());

test('the version, release notes, upgrade guides and checksums must agree', async () => {
    const result = checkRelease();
    assert.equal(result.version, manifest.version);
    assert.deepEqual(result.migrations.map((item) => item.digest), bundle.migrations.map((item) => item.hash));
    assert.ok(result.notes.length > 0);
    assert.equal(sourceCommit(resolve('scripts')), null);
    await assert.rejects(pack(['--check', '--tag', 'v0.0.0']), /tag and manifest/);
    await assert.rejects(pack(['--unknown']), /Usage/);
});

test('unlisted, reordered and altered migrations cannot inherit an online approval', (t) => {
    const root = directory(t);
    const set = (value) => writeFileSync(join(root, 'release.json'), JSON.stringify(value));
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: manifest.version }));
    set(manifest);
    assert.equal(sourceCommit(root), null);
    assert.throws(() => loadRelease(root, { migrations: [...bundle.migrations, { name: 'extra.sql' }] }), /exactly once/);
    const review = structuredClone(manifest);
    const migration = review.migrations.at(-1);
    migration.mode = 'online';
    set(review);
    assert.deepEqual(loadRelease(root, bundle).online, { ...online, [migration.name]: migration.digest });
    assert.throws(() => loadRelease(root, { migrations: bundle.migrations.toReversed() }), /checksum or order/);
    migration.digest = 'e'.repeat(64);
    set(review);
    assert.throws(() => loadRelease(root, bundle), /checksum/);
    set({ ...manifest, version: manifest.version + '-pre' });
    assert.throws(() => loadRelease(root, bundle), /versions/);
    for (const mode of ['unreviewed', 'online']) {
        const copy = structuredClone(manifest);
        copy.migrations[0].mode = mode;
        copy.migrations[1].mode = 'initial';
        set(copy);
        assert.throws(() => loadRelease(root, bundle), /migration mode/);
    }
});

test('the Worker package only includes regular production JS modules', (t) => {
    const root = directory(t);
    mkdirSync(join(root, 'assets'));
    for (const name of ['index.js', 'assets/module.js', 'wrangler.json', 'assets/module.js.map']) writeFileSync(join(root, name), name);
    assert.deepEqual(collectFiles(root, true).map(({ path }) => path), ['assets/module.js', 'index.js']);
    writeFileSync(join(root, '.dev.vars'), 'private');
    assert.throws(() => collectFiles(root, true), /Unexpected/);
    const other = directory(t);
    symlinkSync(root, join(other, 'assets'), 'junction');
    assert.throws(() => collectFiles(other, true), /Unsafe/);
});

test('client assets must have a known type and include notices, HTML and the icon', (t) => {
    const root = directory(t);
    mkdirSync(join(root, 'assets'));
    for (const name of ['index.html', 'favicon.svg', '_headers', '.assetsignore']) writeFileSync(join(root, name), name);
    assert.throws(() => collectFiles(root, false), /third-party-notices/);
    writeFileSync(join(root, 'assets/third-party-notices.txt'), 'licenses');
    assert.equal(collectFiles(root, false).length, 3);
    writeFileSync(join(root, 'assets/private.env'), 'private');
    assert.throws(() => collectFiles(root, false), /Unexpected/);
});

test('integrity verification runs before decoding; provenance binds downloaded packages to the commit', (t) => {
    const folder = directory(t);
    const bytes = gzipSync(JSON.stringify({ version: manifest.version }));
    const encoded = bytes.toString('base64');
    assert.equal(unpack(encoded, digest(bytes)).version, manifest.version);
    assert.throws(() => unpack(encoded, '0'.repeat(64)), /integrity/);
    assert.throws(() => installerName(manifest.version, '../other'));
    assert.throws(() => installerName('../../', 'portable'));
    const file = installerName(manifest.version, 'portable');
    const record = { version: manifest.version, file, sha256: digest(file), payload: digest(bytes), commit: '1'.repeat(40) };
    writeFileSync(join(folder, file), file);
    writeFileSync(join(folder, 'provenance.json'), JSON.stringify(record));
    const info = artifact(folder, record.commit);
    assert.throws(() => artifact(folder, '2'.repeat(40)), /provenance/);
    assert.throws(() => checksums(info), /ENOENT/);
    const files = Object.keys(installerPlatforms).map((platform) => installerName(record.version, platform));
    for (const name of files) writeFileSync(join(folder, name), name);
    assert.deepEqual(checksums(info), files.sort());
    const lines = readFileSync(join(folder, 'SHA256SUMS'), 'utf8').trimEnd().split('\n');
    assert.deepEqual(lines, [...files, 'provenance.json'].map((name) => digest(readFileSync(join(folder, name))) + '  ' + name));
    writeFileSync(join(folder, file), 'damaged');
    assert.throws(() => artifact(folder, record.commit), /provenance/);
});
