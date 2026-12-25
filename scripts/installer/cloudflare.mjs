// No response text, request bodies or credentials are included in diagnostics.
export class InstallerError extends Error {
    constructor(code, message, detail = '') {
        super(message);
        this.code = code;
        this.detail = detail;
    }
}

export function ensure(condition, code, message) {
    if (!condition) throw new InstallerError(code, message);
}

export async function boundedText(response, limit) {
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        ensure(size <= limit, 'INVALID_RESPONSE', 'The response exceeds the expected size.');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

export function cloudflare(token, account, transport = fetch) {
    ensure(typeof token === 'string' && /^[\x21-\x7e]{1,4096}$/.test(token), 'TOKEN', 'Enter a short-lived Cloudflare API token.');
    ensure(/^[a-f0-9]{32}$/.test(account), 'ACCOUNT', 'Use the 32-character Cloudflare account ID.');
    const prefix = `/accounts/${account}`;

    async function request(path, { method = 'GET', body, optional = false, uploadToken, object = false, pageInfo = false } = {}) {
        ensure((path.startsWith(prefix + '/') || /^\/zones[/?]/.test(path)) && !path.includes('..') && !path.includes('\\'),
            'API_PATH', 'Invalid Cloudflare API path.');
        const headers = { Authorization: `Bearer ${uploadToken ?? token}` };
        if (body !== undefined && !(body instanceof FormData)) {
            headers['Content-Type'] = object ? 'application/octet-stream' : 'application/json';
            if (!object) body = JSON.stringify(body);
        }
        const uncertain = method !== 'GET' && !path.endsWith('/query') ? ' Check the current state before retrying.' : '';
        try {
            const response = await transport(`https://api.cloudflare.com/client/v4${path}`, {
                method, headers, body, redirect: 'error', signal: AbortSignal.timeout(body instanceof FormData ? 120_000 : 45_000),
            });
            if (optional && response.status === 404) {
                await response.body?.cancel();
                return null;
            }
            if (!response.ok) {
                await response.body?.cancel();
                const code = [401, 403].includes(response.status) ? 'PERMISSION' : response.status === 429 ? 'LIMIT' : 'API';
                throw new InstallerError(code, `Cloudflare returned HTTP ${response.status}.${uncertain}`, `${method} ${path.split('?')[0]}`);
            }
            const text = await boundedText(response, object ? 16_384 : 8 * 1024 * 1024);
            if (object && method === 'GET') return text;
            const data = JSON.parse(text);
            ensure(data.success === true && data.result !== undefined, 'INVALID_RESPONSE', `Unexpected Cloudflare response.${uncertain}`);
            return pageInfo ? { items: data.result, info: data.result_info } : data.result;
        } catch (error) {
            if (error instanceof InstallerError) throw error;
            throw new InstallerError('NETWORK', `Cloudflare could not confirm the request.${uncertain}`, `${method} ${path.split('?')[0]}`);
        }
    }
    const api = (path, options) => request(prefix + path, options);
    const database = (id) => async (batch) => {
        const result = await api(`/d1/database/${id}/query`, { method: 'POST',
            body: { batch: batch.map(({ sql, params }) => ({ sql, params: params.map(String) })) } });
        ensure(Array.isArray(result) && result.length === batch.length && result.every((item) => item.success === true && Array.isArray(item.results)),
            'DATABASE', 'Cloudflare did not confirm the entire database batch.');
        return result;
    };
    async function list(path) {
        const records = [];
        for (let page = 1; page <= 100; page++) {
            const { items, info } = await request(`${path}${path.includes('?') ? '&' : '?'}page=${page}&per_page=50`, { pageInfo: true });
            ensure(Array.isArray(items), 'INVALID_RESPONSE', 'Expected a list of Cloudflare resources.');
            ensure(info?.page === undefined || info.page === page, 'INCOMPLETE', 'Unexpected Cloudflare pagination.');
            records.push(...items);
            const end = info?.total_pages ? page >= info.total_pages : info?.total_count !== undefined
                ? records.length >= info.total_count : items.length < (info?.per_page || 50);
            if (end) {
                ensure(info?.total_count === undefined || records.length === info.total_count,
                    'INCOMPLETE', 'Cloudflare returned an incomplete resource inventory.');
                return records;
            }
            ensure(items.length, 'INCOMPLETE', 'Unexpected empty Cloudflare page.');
        }
        throw new InstallerError('INCOMPLETE', 'Cannot safely inventory all resources.');
    }
    return { account, api, request, database, list };
}
