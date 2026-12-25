import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildMigrationBundle } from './migration-bundle.mjs';
import { spawnSync } from 'node:child_process';
import { stableVersion } from '../src/shared/releases.ts';

export function sourceCommit(root) {
    const git = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const top = git(['rev-parse', '--show-toplevel']);
    if (top.status !== 0) return null;
    // An archive unpacked inside another checkout must not inherit its commit.
    if (realpathSync(top.stdout.trim()) !== realpathSync(root)) return null;
    const result = git(['rev-parse', 'HEAD']);
    return result.status === 0 && /^[0-9a-f]{40}$/.test(result.stdout.trim()) ? result.stdout.trim() : null;
}

export function loadRelease(root, bundle = buildMigrationBundle(root)) {
    const manifest = JSON.parse(readFileSync(resolve(root, 'release.json'), 'utf8'));
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    if (!stableVersion(manifest.version) || manifest.version !== pkg.version) throw new Error('Release and package versions must agree.');
    if (!Array.isArray(manifest.migrations) || !manifest.migrations.length || manifest.migrations.length !== bundle.migrations.length) {
        throw new Error('List every migration exactly once in release.json.');
    }
    const online = {};
    for (const [index, { name, hash }] of bundle.migrations.entries()) {
        const entry = manifest.migrations[index];
        if (entry.name !== name || entry.digest !== hash || !/^[a-f0-9]{64}$/.test(hash)) throw new Error(`Migration checksum or order differs: ${name}.`);
        if (entry.mode === 'online') online[name] = hash;
        else if (entry.mode !== 'initial' || Object.keys(online).length) throw new Error(`Unreviewed migration mode: ${name}.`);
    }
    return { manifest, online, bundle };
}
