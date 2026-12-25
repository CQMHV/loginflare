import { randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { ensure, InstallerError } from './cloudflare.mjs';
import { digest } from './payload.mjs';
import { verifyMediaHeaders } from '../public-assets.mjs';

export const validDomain = (host) => typeof host === 'string' && host.length <= 253
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host)
    && host.split('.').every((label) => label.length <= 63)
    && !['workers.dev', 'localhost'].some((base) => host === base || host.endsWith('.' + base));

export async function findZone({ account, request }, host) {
    const labels = host.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
        const name = labels.slice(i).join('.');
        const zones = await request(`/zones?${new URLSearchParams({ 'account.id': account, name, status: 'active' })}`);
        const zone = zones.find((z) => z.name === name && z.account.id === account && z.status === 'active');
        if (zone) {
            ensure(/^[a-f0-9]{32}$/.test(zone.id) && host !== `notify.${name}`, 'DOMAIN', 'Choose a login domain separate from the sending domain.');
            return { zone: zone.id, zoneName: name };
        }
    }
    throw new InstallerError('ZONE', 'No active zone for this hostname was found in the selected account.');
}

function records(client, zone, hostname) {
    return client.list(`/zones/${zone}/dns_records?name=${encodeURIComponent(hostname)}`);
}

export async function domainStatus(client, target, allowAttach) {
    const hostname = new URL(target.origin).hostname;
    const domains = await client.list(`/accounts/${client.account}/workers/domains?hostname=${hostname}`);
    const existing = domains.find((item) => item.hostname === hostname);
    if (existing) {
        ensure(existing.service === target.name && existing.enabled !== false && existing.zone_id === target.zone,
            'DOMAIN_CONFLICT', 'The hostname is disabled or belongs to another service.');
        return true;
    }
    ensure(allowAttach, 'DOMAIN_MISSING', 'The configured Worker domain is missing. Restore it before updating.');
    const conflict = (await records(client, target.zone, hostname)).find(({ type }) => ['A', 'AAAA', 'CNAME', 'NS'].includes(type));
    if (conflict) throw new InstallerError('DNS_CONFLICT', 'A DNS record already uses the login domain.', `${conflict.type} ${hostname}`);
    return false;
}

export async function attachDomain(client, target) {
    if (await domainStatus(client, target, true)) return;
    const hostname = new URL(target.origin).hostname;
    await client.api('/workers/domains', { method: 'PUT', body: { hostname, service: target.name, zone_id: target.zone, enabled: true } });
    await domainStatus(client, target, false);
}

function dnsValue({ type, content }) {
    if (type === 'MX') return content.replace(/\.$/, '').toLowerCase();
    if (type === 'TXT' && /^(?:"(?:[^"\\]|\\.)*"\s*)+$/.test(content)) {
        return Array.from(content.matchAll(/"((?:[^"\\]|\\.)*)"/g), (part) => part[1]).join('');
    }
    return content;
}

function recordKey(record) {
    ensure(['TXT', 'MX'].includes(record?.type) && typeof record.name === 'string' && typeof record.content === 'string',
        'EMAIL', 'Cloudflare did not identify the sending DNS record.');
    return JSON.stringify([record.type, record.name, dnsValue(record), record.priority ?? null, record.ttl ?? 1]);
}

// Cloudflare's preview POST is read-only. Only missing records can be added safely.
export async function previewMail(client, target) {
    const name = `notify.${target.zoneName}`;
    const result = await client.request(`/zones/${target.zone}/email/sending/subdomains/preview`,
        { method: 'POST', body: { name } });
    const issues = result?.errors ?? [];
    ensure(Array.isArray(issues) && Array.isArray(result?.records) && result.records.length > 0,
        'EMAIL', 'Cloudflare did not return a sending DNS preview.');
    const missing = new Set(), approved = [];
    for (const issue of issues) {
        const match = /^(mx|spf|dkim|dmarc)\.missing$/.exec(issue?.code);
        if (!match) throw new InstallerError('DNS_CONFLICT', 'Resolve sending DNS conflicts in Cloudflare before continuing.', name);
        missing.add(match[1]);
        const key = recordKey(issue.missing);
        ensure(result.records.some((record) => recordKey(record) === key), 'EMAIL', 'The sending DNS preview is inconsistent.');
        approved.push(key);
    }
    ensure(result.records.every((item) => typeof item?.name === 'string'
        && (item.name === target.zoneName || item.name.endsWith('.' + target.zoneName))
        && item.name !== new URL(target.origin).hostname), 'DNS_CONFLICT', 'Choose a domain separate from the sending records.');
    return { sendingDomain: name, missingDns: [...missing].sort(), approved: approved.sort() };
}

// Inspect the entire DNS plan before creating any records. Never replace an operator's MX, SPF or DKIM.
export async function prepareMail(client, target, approved, pause = wait) {
    const { zone, zoneName } = target;
    const name = `notify.${zoneName}`;
    const base = `/zones/${zone}/email/sending/subdomains`;
    const find = async () => (await client.list(base)).find((item) => item.name === name);
    const domain = await find() ?? await client.request(base, { method: 'POST', body: { name } });
    ensure(domain.name === name && /^[a-f0-9]{32}$/.test(domain.tag), 'EMAIL', 'Could not identify the sending domain.');
    const desired = await client.list(`${base}/${domain.tag}/dns`);
    ensure(desired?.length, 'EMAIL_PENDING', 'The sending domain is still being prepared. Run the same installation again later.');
    const missing = [];
    for (const [hostname, group] of Map.groupBy(desired, (record) => record.name)) {
        ensure(hostname === zoneName || hostname.endsWith('.' + zoneName), 'EMAIL', 'Unexpected sending domain record.');
        const existing = await records(client, zone, hostname);
        const same = (item, record) => item.type === record.type && dnsValue(item) === dnsValue(record)
            && (item.priority ?? null) === (record.priority ?? null);
        for (const item of existing) {
            if (group.some((record) => same(item, record))) continue;
            if (item.type === 'CNAME' || group.some((record) => item.type === record.type
                && (item.type !== 'TXT' || !/^v=spf1\b/i.test(dnsValue(record)) || /^v=spf1\b/i.test(dnsValue(item))))) {
                throw new InstallerError('DNS_CONFLICT', 'A DNS record conflicts with the sending domain.', `${item.type} ${hostname}`);
            }
        }
        for (const record of group) {
            if (!existing.some((item) => same(item, record))) missing.push(record);
        }
    }
    // A change between confirmation and provisioning must not authorize an additional DNS write.
    const allowed = new Set(approved);
    ensure(missing.every((record) => allowed.delete(recordKey(record))),
        'STALE', 'The sending DNS records changed. Review a new plan before continuing.');
    for (const { type, name, content, priority, ttl } of missing) {
        await client.request(`/zones/${zone}/dns_records`, { method: 'POST', body: { type, name, content, priority, ttl: ttl ?? 1 } });
    }
    if (!missing.length && domain.enabled) return;
    for (let i = 0; i < 6; i++) {
        await pause(10_000);
        if ((await find())?.enabled) return;
    }
    throw new InstallerError('EMAIL_PENDING', 'Waiting for Cloudflare to verify email DNS. Resume the same installation later.', name);
}

export async function storage(api, target, media, create, request = fetch) {
    for (const [bucket, publicBase] of [[target.privateBucket, ''], [target.avatars, media]]) {
        const path = `/r2/buckets/${bucket}`;
        const current = await api(path, { optional: true });
        ensure(current || create, 'BUCKET_MISSING', 'A required bucket is missing. Restore the original before continuing.');
        if (!current) await api('/r2/buckets', { method: 'POST', body: { name: bucket } });
        const managed = await api(`${path}/domains/managed`);
        const { domains } = await api(`${path}/domains/custom`);
        ensure(managed.enabled === false && Array.isArray(domains) && domains.length === (publicBase ? 1 : 0),
            'BUCKET_PUBLIC', 'Check R2 public access and custom domains. The private bucket must never be public.');
        if (publicBase) {
            const [domain] = domains;
            ensure(domain.domain === new URL(publicBase).hostname && domain.enabled && domain.status?.ownership === 'active'
                && domain.status?.ssl === 'active', 'MEDIA', 'The media hostname must be active on the media bucket.');
            try { await verifyMediaHeaders(publicBase, request); }
            catch { throw new InstallerError('MEDIA', 'Check the media domain security headers, including on 404 responses.'); }
        }
    }
}

async function widget(client, target) {
    const name = `Loginflare ${target.instanceId}`, host = new URL(target.origin).hostname;
    const matches = (await client.list(`/accounts/${target.account}/challenges/widgets`)).filter((item) => item.name === name);
    ensure(matches.length <= 1, 'WIDGET', 'More than one Turnstile widget matches this installation.');
    const result = matches.length
        ? await client.api(`/challenges/widgets/${encodeURIComponent(matches[0].sitekey)}`)
        : await client.api('/challenges/widgets', { method: 'POST', body: { name, domains: [host], mode: 'managed', clearance_level: 'no_clearance' } });
    ensure(result.name === name && result.domains?.length === 1 && result.domains[0] === host && result.mode === 'managed'
        && result.secret && result.sitekey, 'WIDGET', 'Turnstile does not match the login hostname or did not return a key.');
    return result;
}

export async function verifyKeys(api, target, fingerprint) {
    const source = await api(`/r2/buckets/${target.privateBucket}/objects/installation.json`, { object: true, optional: true });
    ensure(source && digest(source) === fingerprint, 'KEYS', 'Restore the private material that matches the installation.');
}

export async function initialize(client, target, query, adminEmail) {
    const { instanceId, origin, zoneName } = target;
    const key = `/r2/buckets/${target.privateBucket}/objects/installation.json`;
    const emailFrom = `noreply@notify.${zoneName}`;
    const adminDigest = digest(JSON.stringify([instanceId, adminEmail]));
    const turnstile = await widget(client, target);
    let source = await client.api(key, { object: true, optional: true });
    if (source === null) {
        source = JSON.stringify({ instanceId, origin, emailFrom, adminDigest, authSecret: randomBytes(48).toString('hex'),
            siteKey: turnstile.sitekey, turnstileSecret: turnstile.secret });
        await client.api(key, { method: 'PUT', object: true, body: source });
        ensure(await client.api(key, { object: true }) === source, 'KEYS', 'Cannot verify the new private material.');
    }
    const material = JSON.parse(source);
    ensure(material.instanceId === instanceId && material.origin === origin && material.emailFrom === emailFrom && material.adminDigest === adminDigest
        && /^[0-9a-f]{96}$/.test(material.authSecret) && material.siteKey === turnstile.sitekey
        && material.turnstileSecret === turnstile.secret, 'KEYS', 'Private material conflicts with this installation. Nothing was replaced.');
    await query([{ sql: `INSERT INTO lfInstallation (id, instanceId, origin, zoneName, adminEmail, fingerprint)
        VALUES (1, ?, ?, ?, ?, ?)`, params: [instanceId, origin, zoneName, adminEmail, digest(source)] }]);
}
