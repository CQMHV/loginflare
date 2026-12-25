import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { loadRelease, sourceCommit } from './release-manifest.mjs';
import { installerName } from '../src/shared/releases.ts';
import { digest } from './installer/payload.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const types = {
    '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

function git(args) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30_000 });
    if (result.status !== 0) throw new Error(`Cannot verify Git ${args[0]}.`);
    return result.stdout.trim();
}

export function checkRelease(directory = root) {
    const { manifest } = loadRelease(directory);
    const notes = readFileSync(resolve(directory, 'CHANGELOG.md'), 'utf8').replaceAll('\r\n', '\n')
        .split(`## ${manifest.version}\n`)[1]?.split('\n## ')[0]?.trim();
    if (!notes) throw new Error('The target version needs release notes.');
    for (const doc of ['docs/upgrading.md', 'docs/upgrading.zh-CN.md']) {
        if (!readFileSync(resolve(directory, doc), 'utf8').includes(manifest.version)) throw new Error(`${doc} must document the target version.`);
    }
    return { ...manifest, notes };
}

function read(path) {
    if (!lstatSync(path).isFile()) throw new Error('Only regular files can be packaged.');
    return readFileSync(path);
}

export function collectFiles(directory, worker) {
    const files = [];
    function visit(parent) {
        for (const filename of readdirSync(join(directory, parent)).sort()) {
            const path = parent + filename;
            const location = join(directory, path);
            const stat = lstatSync(location);
            if (stat.isSymbolicLink() || !/^[a-zA-Z0-9._-]+$/.test(filename)) throw new Error(`Unsafe build path: ${path}.`);
            if (worker && (path === 'wrangler.json' || path === '.vite' || path.endsWith('.js.map'))) continue;
            if (!worker && (path === '.assetsignore' || path === '_headers')) continue;
            if (stat.isDirectory() && path === 'assets') { visit('assets/'); continue; }
            const allowed = worker ? /^(?:index|assets\/[\w.-]+)\.js$/ : /^(?:index\.html|favicon\.svg|assets\/[\w-][\w.-]*)$/;
            const type = types[extname(path)];
            if (!stat.isFile() || !allowed.test(path) || !type) throw new Error(`Unexpected build output: ${path}.`);
            files.push({ path, type, body: read(location).toString('base64') });
        }
    }
    visit('');
    for (const required of worker ? ['index.js'] : ['index.html', 'favicon.svg', 'assets/third-party-notices.txt']) {
        if (!files.some(({ path, body }) => path === required && body)) throw new Error(`Missing ${required}.`);
    }
    return files;
}

export function collectRelease(commit) {
    const { manifest, online, bundle } = loadRelease(root);
    const { compatibility_date, compatibility_flags, assets, triggers, observability, ratelimits } =
        JSON.parse(read(join(root, 'scripts/installer/wrangler.build.jsonc')));
    const directory = join(root, 'work/distribution');
    const modules = collectFiles(join(directory, 'loginflare'), true);
    const client = join(directory, 'client');
    const ui = {};
    for (const name of ['index.html', 'installer.js', 'installer.css']) {
        ui[name] = read(join(root, 'scripts/installer/ui', name)).toString();
    }
    ui['favicon.svg'] = read(join(root, 'public/favicon.svg')).toString();
    const licenses = ['LICENSE', 'LICENSE-APACHE', 'LICENSE-MIT'].map((file) => read(join(root, file)).toString());
    return {
        version: manifest.version, commit, modules, assets: collectFiles(client, false), ui, licenses,
        config: { compatibility_date, compatibility_flags, observability, ratelimits, triggers,
            assets: { run_worker_first: assets.run_worker_first, not_found_handling: assets.not_found_handling,
                _headers: read(join(client, '_headers')).toString() } },
        bundle: { migrations: bundle.migrations, objects: bundle.objects, hash: bundle.hash }, online,
    };
}

export async function buildInstaller(data, output) {
    const bytes = gzipSync(JSON.stringify(data), { level: 9 });
    const checksum = digest(bytes);
    const result = await build({
        configFile: false, envDir: false, publicDir: false, logLevel: 'error',
        define: { __PACKAGE_DATA__: JSON.stringify(bytes.toString('base64')), __PACKAGE_DIGEST__: JSON.stringify(checksum) },
        build: { write: false, target: 'node24', minify: false, ssr: join(root, 'scripts/installer/entry.mjs'),
            rolldownOptions: { output: { format: 'es' } } },
    });
    const [entry, ...others] = result.output;
    if (others.length || entry.type !== 'chunk' || [...entry.imports, ...entry.dynamicImports].some((id) => !id.startsWith('node:'))) {
        throw new Error('The installer must be one module with only Node.js built-ins.');
    }
    mkdirSync(output, { recursive: true });
    const file = installerName(data.version, 'portable');
    writeFileSync(join(output, file), entry.code);
    return { file, sha256: digest(entry.code), payload: checksum };
}

export async function main(input) {
    const args = input.filter((arg) => arg !== '--');
    const check = args[0] === '--check';
    if (check) args.shift();
    if (args.length && (args.length !== 2 || args[0] !== '--tag')) throw new Error('Usage: release:pack [--check] [--tag vVERSION]');
    const tag = args[1];
    const { version, notes } = checkRelease();
    if (tag !== undefined && tag !== `v${version}`) throw new Error('Release tag and manifest version differ.');
    const head = sourceCommit(root);
    const clean = () => head && !git(['status', '--porcelain', '--untracked-files=normal']);
    if (tag && (!clean() || git(['rev-parse', `refs/tags/${tag}^{commit}`]) !== head || git(['branch', '--show-current']) !== 'main')) {
        throw new Error('Dispatch from clean main at the exact version tag commit.');
    }
    if (check) { console.log(`Validated Loginflare ${version}.`); return; }
    const result = spawnSync(process.execPath, ['scripts/build.mjs', '--distribution'], { cwd: root, stdio: 'inherit' });
    if (result.status !== 0) throw new Error('Distribution build failed.');
    if (tag && (!clean() || sourceCommit(root) !== head)) throw new Error('Release sources changed during the build.');
    const commit = clean() ? head : 'local';
    const output = join(root, 'work/installers', version);
    const artifact = await buildInstaller(collectRelease(commit), output);
    writeFileSync(join(output, 'release-notes.md'), notes + '\n');
    writeFileSync(join(output, 'provenance.json'), JSON.stringify({ version, commit, ...artifact }, null, 4) + '\n');
    console.log(`Packaged ${artifact.file} (${artifact.sha256}) from ${commit}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try { await main(process.argv.slice(2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
}
