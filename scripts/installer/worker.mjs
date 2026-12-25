import { digest } from './payload.mjs';
import { ensure } from './cloudflare.mjs';
import { stableVersion } from '../../src/shared/releases.ts';

const identifier = /^[a-f0-9-]{32,36}$/;
const tag = (target) => `loginflare-${target.instanceId}`;
export const ownerTag = (account, name, origin, email) => `owner-${digest(JSON.stringify([account, name, origin, email]))}`;

export function workerDetails(api, name) {
    return api(`/workers/workers/${name}`, { optional: true });
}

function assertOwner(worker, target) {
    ensure(worker?.name === target.name && identifier.test(worker.id) && worker.tags?.includes(tag(target))
        && worker.tags.includes(target.owner) && !worker.subdomain?.enabled && !worker.subdomain?.previews_enabled,
        'WORKER_CONFLICT', 'The Worker name belongs to a different installation.');
}

export async function createWorker(api, target, config) {
    const worker = await api('/workers/workers', { method: 'POST', body: {
        name: target.name, tags: [tag(target), target.owner], subdomain: { enabled: false, previews_enabled: false },
        logpush: false, tail_consumers: [], observability: config.observability,
    } });
    assertOwner(worker, target);
    return worker;
}

// Latest uploaded code may be an unpromoted version. Read the deployment receiving traffic.
export async function activeVersion(api, worker, target) {
    if (!worker) return null;
    assertOwner(worker, target);
    if (worker.deployed_on === null) return null;
    const result = await api(`/workers/scripts/${target.name}/deployments`);
    ensure(Array.isArray(result?.deployments), 'DEPLOYMENT', 'Cannot determine the active deployment.');
    if (!result.deployments.length) return null;
    const { versions } = result.deployments[0];
    ensure(versions?.length === 1 && versions[0].percentage === 100 && identifier.test(versions[0].version_id),
        'SPLIT', 'Finish the current traffic rollout before running the installer.');
    const id = versions[0].version_id;
    const code = await api(`/workers/workers/${worker.id}/versions/${id}`);
    ensure(Array.isArray(code.bindings) && new Set(code.bindings.map(({ name }) => name)).size === code.bindings.length,
        'BINDINGS', 'The active Worker has missing or ambiguous bindings.');
    const binding = (name) => code.bindings.find((item) => item.name === name);
    const text = (name) => binding(name)?.type === 'plain_text' ? binding(name).text : undefined;
    const version = text('LOGINFLARE_RELEASE_VERSION'), build = text('LOGINFLARE_BUILD_ID');
    const commit = text('LOGINFLARE_SOURCE_COMMIT'), checksum = text('LOGINFLARE_PACKAGE_DIGEST');
    ensure(code.id === id && text('LOGINFLARE_INSTANCE_ID') === target.instanceId && text('LOGINFLARE_WORKER_NAME') === target.name
        && stableVersion(version) && build && commit && /^[0-9a-f]{64}$/.test(checksum)
        && text('APP_ENV') === 'production' && binding('EMAIL')?.type === 'send_email'
        && binding('ASSETS')?.type === 'assets' && binding('REQUEST_LIMITER')?.type === 'ratelimit'
        && binding('DB')?.type === 'd1' && binding('DB').database_id === target.database
        && binding('AVATARS')?.type === 'r2_bucket' && binding('AVATARS').bucket_name === target.avatars
        && binding('PRIVATE')?.type === 'r2_bucket' && binding('PRIVATE').bucket_name === target.privateBucket,
    'BINDINGS', 'The active Worker has missing or unexpected resource bindings.');
    return { id, build, version, commit, digest: checksum, media: text('PUBLIC_ASSETS_URL') ?? '' };
}

export async function uploadAssets(api, name, assets) {
    const byHash = new Map();
    const manifest = {};
    for (const asset of assets) {
        const bytes = Buffer.from(asset.body, 'base64');
        const hash = digest(Buffer.concat([Buffer.from(asset.type + '\0'), bytes])).slice(0, 32);
        manifest['/' + asset.path] = { hash, size: bytes.length };
        byHash.set(hash, asset);
    }
    const session = await api(`/workers/scripts/${name}/assets-upload-session`, { method: 'POST', body: { manifest } });
    ensure(session?.jwt && Array.isArray(session.buckets), 'ASSETS', 'Invalid asset upload session.');
    if (!session.buckets.length) return session.jwt;
    let completion;
    for (const hashes of session.buckets) {
        const form = new FormData();
        for (const hash of hashes) {
            const asset = byHash.get(hash);
            ensure(asset, 'ASSETS', 'Cloudflare requested an asset outside the release.');
            form.set(hash, new Blob([asset.body], { type: asset.type }), hash);
        }
        const result = await api('/workers/assets/upload?base64=true', { method: 'POST', uploadToken: session.jwt, body: form });
        if (result?.jwt) completion = result.jwt;
    }
    ensure(completion, 'ASSETS', 'The asset upload did not complete.');
    return completion;
}

export function versionBody(data, target, build, jwt, media) {
    const { compatibility_date, compatibility_flags, assets, ratelimits } = data.config;
    const { _headers, ...config } = assets;
    const variables = {
        APP_ENV: 'production', PUBLIC_ASSETS_URL: media, LOGINFLARE_WORKER_NAME: target.name,
        LOGINFLARE_INSTANCE_ID: target.instanceId, LOGINFLARE_BUILD_ID: build, LOGINFLARE_RELEASE_VERSION: data.version,
        LOGINFLARE_SOURCE_COMMIT: data.commit, LOGINFLARE_PACKAGE_DIGEST: data.digest,
    };
    return {
        compatibility_date, compatibility_flags, assets: { jwt, config }, main_module: 'index.js',
        annotations: { 'workers/message': `Loginflare ${data.version}` },
        modules: [
            ...data.modules.map(({ path, body }) => ({ name: path, content_base64: body, content_type: 'application/javascript+module' })),
            { name: '_headers', content_base64: Buffer.from(_headers).toString('base64'), content_type: 'text/plain' },
        ],
        bindings: [
            { name: 'DB', type: 'd1', database_id: target.database },
            { name: 'PRIVATE', type: 'r2_bucket', bucket_name: target.privateBucket },
            { name: 'AVATARS', type: 'r2_bucket', bucket_name: target.avatars },
            { name: 'EMAIL', type: 'send_email' }, { name: 'ASSETS', type: 'assets' },
            ...ratelimits.map((item) => ({ ...item, type: 'ratelimit' })),
            ...Object.entries(variables).map(([name, text]) => ({ name, type: 'plain_text', text })),
        ],
    };
}
