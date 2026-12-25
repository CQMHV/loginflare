import { readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installerName, installerPlatforms, stableVersion } from '../src/shared/releases.ts';
import { digest } from './installer/payload.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checksum = /^[0-9a-f]{64}$/;

function hashFile(file) {
    if (!lstatSync(file).isFile()) throw new Error('Expected a regular release file.');
    return digest(readFileSync(file));
}

// Native runners consume the exact module exercised by distribution tests.
export function artifact(directory, expectedCommit = process.env.GITHUB_SHA) {
    const { version } = JSON.parse(readFileSync(join(root, 'release.json'), 'utf8'));
    if (!stableVersion(version)) throw new Error('Invalid release version.');
    const folder = directory ?? join(root, 'work/installers', version);
    const info = JSON.parse(readFileSync(join(folder, 'provenance.json'), 'utf8'));
    if (info.version !== version || info.file !== installerName(version, 'portable')
        || (expectedCommit && info.commit !== expectedCommit)
        || !checksum.test(info.payload) || hashFile(join(folder, info.file)) !== info.sha256) {
        throw new Error('Installer provenance does not match the release.');
    }
    return { ...info, folder };
}

export function checksums(info) {
    const files = Object.keys(installerPlatforms).map((platform) => installerName(info.version, platform)).sort();
    const rows = [...files, 'provenance.json'].map((name) => `${hashFile(join(info.folder, name))}  ${name}\n`);
    writeFileSync(join(info.folder, 'SHA256SUMS'), rows.join(''));
    return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const info = artifact();
    if (process.argv[2] !== `v${info.version}` || !/^[0-9a-f]{40}$/.test(info.commit)) throw new Error('An exact release tag and source commit are required.');
    for (const name of checksums(info)) console.log(join(info.folder, name));
}
