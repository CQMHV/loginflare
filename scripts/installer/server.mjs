import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cloudflare, ensure } from './cloudflare.mjs';
import { plan, apply, diagnostic } from './manage.mjs';
import { summary } from './payload.mjs';

const files = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/installer.js': ['installer.js', 'text/javascript; charset=utf-8'],
    '/installer.css': ['installer.css', 'text/css; charset=utf-8'],
    '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

async function readInput(request) {
    const chunks = [];
    let length = 0;
    for await (const chunk of request) {
        length += chunk.length;
        ensure(length <= 12_288, 'INPUT', 'The request is too large.');
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// A random fragment authenticates one local session. It never appears in the HTTP request URL.
export async function serve(data, { transport, request, pause, idleMs = 15 * 60_000 } = {}) {
    const session = randomBytes(32).toString('base64url');
    let origin, host, timer, busy = false, approved, stage = 'idle';
    const activity = () => {
        clearTimeout(timer);
        timer = setTimeout(() => { if (!busy) server.close(); }, idleMs);
        timer.unref();
    };
    const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        const json = (status, value) => {
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(value));
        };
        if (!host || req.headers.host !== host) return json(403, {});
        if (req.method === 'GET' && Object.hasOwn(files, req.url)) {
            const [name, type] = files[req.url];
            res.writeHead(200, { 'Content-Type': type });
            res.end(data.ui[name]);
            return;
        }
        if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-loginflare-session'] !== session
            || req.headers['content-type'] !== 'application/json') return json(403, {});
        activity();
        if (req.url === '/api/info') return json(200, { ...summary(data), stage, busy });
        if (busy) return json(409, { code: 'BUSY', message: 'An operation is running.' });
        if (req.url === '/api/close') {
            json(200, {});
            server.close();
            return;
        }
        if (!['/api/plan', '/api/apply'].includes(req.url)) return json(404, {});
        busy = true;
        stage = 'checking';
        try {
            const { token, input, proof } = await readInput(req);
            const client = cloudflare(token, input?.account, transport);
            if (req.url === '/api/plan') {
                approved = undefined;
                const report = await plan(data, client, input, { request });
                approved = report.proof;
                json(200, report);
            } else {
                ensure(approved && proof === approved, 'STALE', 'Review a fresh plan before continuing.');
                approved = undefined;
                const result = await apply(data, client, input, proof, { request, pause, progress: (value) => { stage = value; } });
                json(200, result);
            }
        } catch (error) {
            json(400, diagnostic(error));
        } finally {
            busy = false;
            stage = 'idle';
            activity();
        }
    });
    server.on('close', () => clearTimeout(timer));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    host = `127.0.0.1:${server.address().port}`;
    origin = `http://${host}`;
    activity();
    return { server, url: `${origin}/#${session}` };
}
