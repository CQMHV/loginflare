import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { installerName } from '../src/shared/releases.ts';
import { artifact } from './artifacts.mjs';
import { digest } from './installer/payload.mjs';

const runtime = 'v26.15.1';
const licenseHash = '1566d3e45ef9276ddbf693d9eb7e4fa60d25261c13f9feebb800158294d88cc8';
if (process.version !== runtime) throw new Error(`Use Node.js ${runtime} for native packaging.`);
const platform = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform];
const info = artifact();
const name = installerName(info.version, `${platform}-${process.arch}`);
const output = join(info.folder, name);
const scratch = resolve(info.folder, '../../native', name);
mkdirSync(scratch, { recursive: true });

async function nodeLicense() {
    const bin = dirname(process.execPath);
    for (const path of [join(bin, 'LICENSE'), join(bin, '../LICENSE')]) {
        if (!existsSync(path)) continue;
        const text = readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
        if (digest(text) === licenseHash) return text;
    }
    const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/${runtime}/LICENSE`,
        { signal: AbortSignal.timeout(30_000), redirect: 'error' });
    const text = await response.text();
    if (!response.ok || digest(text) !== licenseHash) throw new Error('Cannot verify the Node.js redistribution notices.');
    return text;
}

function execute(command, args) {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120_000, windowsHide: true });
    if (result.status !== 0) throw result.error ?? new Error(result.stderr || 'Native build failed.');
    return result.stdout.trim();
}

const license = join(scratch, 'LICENSE');
writeFileSync(license, await nodeLicense());
const config = join(scratch, 'sea.json');
writeFileSync(config, JSON.stringify({
    main: join(info.folder, info.file), mainFormat: 'module', output,
    disableExperimentalSEAWarning: true, execArgvExtension: 'none',
    useCodeCache: false, useSnapshot: false, assets: { 'node-license': license },
}));
execute(process.execPath, ['--build-sea', config]);
if (process.platform === 'darwin') {
    execute('/usr/bin/codesign', ['--force', '--sign', '-', output]);
    execute('/usr/bin/codesign', ['--verify', output]);
}
const details = JSON.parse(execute(output, ['info']));
if (details.version !== info.version || details.commit !== info.commit || details.digest !== info.payload
    || execute(output, ['--version']) !== info.version) throw new Error('The executable did not load the expected payload.');
console.log(`Verified ${name} (${digest(readFileSync(output))}).`);
