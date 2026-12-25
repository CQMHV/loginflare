import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

// The executable and the portable entry point contain the same immutable payload.
// Authenticate the complete download using its release attestation before running it.
export function unpack(encoded, expected) {
    const bytes = Buffer.from(encoded, 'base64');
    if (digest(bytes) !== expected) throw new Error('The embedded release failed its integrity check.');
    const data = JSON.parse(gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 }));
    return { ...data, digest: expected };
}

export function summary({ version, commit, digest, modules, assets, bundle }) {
    return { version, commit, digest, modules: modules.length, assets: assets.length, migrations: bundle.migrations.length };
}
