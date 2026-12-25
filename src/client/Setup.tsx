import { useEffect, useState, type FormEvent } from 'react';
import { defaultBranding } from '../shared/branding';
import './styles.css';
import './setup.css';

type Status = { canonical: boolean; publicUrl: string; completed: boolean; branding: { name: string; logoUrl: string } };
const copy = {
    en: {
        title: 'Set up your login service', docs: 'Deployment and recovery guide',
        open: 'Open your login domain', complete: 'Installation is complete.',
        inviteTitle: 'Create the first administrator', invite: 'Send setup link',
        inviteHelp: 'We’ll send a setup link to the administrator address specified in the installer.',
        sent: 'Check that mailbox for the link. It expires in 20 minutes.',
        username: 'Username', password: 'Password', create: 'Create administrator',
        invalid: 'This link is invalid or has expired. Request a new setup link.',
        unavailable: 'Could not continue. Try again in a moment.',
        delivery: 'Check Email Sending in Cloudflare and try again.',
        input: 'Use 3–30 letters, digits, dots or underscores and a password of 8–128 characters.',
        login: 'Go to sign in', again: 'Request a setup link', limited: 'Too many requests. Please try again later.',
    },
    zh: {
        title: '安装登录服务', docs: '部署与恢复说明',
        open: '打开正式登录域名', complete: '安装已完成。',
        inviteTitle: '创建首个管理员', invite: '发送安装链接',
        inviteHelp: '安装链接会发往你在安装器中指定的管理员邮箱。',
        sent: '请到该邮箱查收安装链接。链接在 20 分钟后失效。',
        username: '用户名', password: '密码', create: '创建管理员',
        invalid: '链接无效或已过期，请重新请求安装链接。',
        unavailable: '暂时无法继续，请稍后重试。',
        delivery: '请检查 Cloudflare 的 Email Sending 后重试。',
        input: '用户名须为 3–30 个字母、数字、点或下划线，密码须为 8–128 个字符。',
        login: '前往登录', again: '请求安装链接', limited: '请求过于频繁，请稍后再试。',
    },
};
const issueMessages: Record<string, keyof typeof copy.en> = {
    INVALID_OR_EXPIRED_LINK: 'invalid', INVALID_INPUT: 'input', EMAIL_DELIVERY_FAILED: 'delivery', TOO_MANY_REQUESTS: 'limited',
};

// Keep the proof in this tab's memory only. Removing the fragment also keeps
// it out of copied addresses after the administrator opens the page.
const initialToken = /^#[0-9a-f]{64}$/.test(location.hash) ? location.hash.slice(1) : '';
if (location.hash) history.replaceState(null, '', location.pathname);

async function post(action: string, input: object) {
    const response = await fetch(`/api/setup/${action}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    const result = await response.json() as { code?: string };
    if (!response.ok) throw new Error(result.code ?? 'INSTALLATION_UNAVAILABLE');
}

export default function Setup() {
    const chinese = location.pathname.startsWith('/zh-cn/') || (!location.pathname.startsWith('/en-us/') && navigator.language.startsWith('zh'));
    const text = copy[chinese ? 'zh' : 'en'], locale = chinese ? 'zh-CN' : 'en-US';
    const [status, setStatus] = useState<Status>();
    useEffect(() => {
        if (status) document.title = status.branding.name;
    }, [status?.branding.name]);
    const [token, setToken] = useState(initialToken);
    const [error, setError] = useState('');
    const [sent, setSent] = useState(false);
    const [complete, setComplete] = useState(false);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        void fetch('/api/setup/status', { signal: controller.signal }).then(async (response) => {
            if (!response.ok) throw new Error();
            setStatus(await response.json() as Status);
        }).catch(() => { if (!controller.signal.aborted) setError('INSTALLATION_UNAVAILABLE'); });
        return () => controller.abort();
    }, []);
    const submit = async (event?: FormEvent<HTMLFormElement>) => {
        event?.preventDefault();
        const fields = event ? new FormData(event.currentTarget) : null;
        setError(''); setBusy(true);
        try {
            if (fields) {
                await post('claim', { token, username: fields.get('username'), password: fields.get('password'), locale });
                setToken(''); setComplete(true);
            } else {
                await post('invite', { locale });
                setSent(true);
            }
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'INSTALLATION_UNAVAILABLE'); }
        finally { setBusy(false); }
    };
    const readable = error && text[Object.hasOwn(issueMessages, error) ? issueMessages[error] : 'unavailable'];
    return <main className="setup-shell">
        <header className="setup-brand"><img src={status?.branding.logoUrl ?? '/favicon.svg'} alt="" /> {status?.branding.name ?? defaultBranding.name}</header>
        <section className="setup-card">
            <h1>{status?.canonical && !complete && !status.completed ? text.inviteTitle : text.title}</h1>
            {readable && <div className="setup-notice" role="alert"><p>{readable}</p><code>{error}</code></div>}
            {status && (complete || status.completed ? <><p>{text.complete}</p><a href={status.publicUrl}>{text.login}</a></>
                : !status.canonical ? <a href={`${status.publicUrl}/setup`}>{text.open}</a>
                : token ? <form onSubmit={(event) => void submit(event)}>
                    <label>{text.username}<input name="username" autoComplete="username" pattern="[a-zA-Z0-9_.]{3,30}" required /></label>
                    <label>{text.password}<input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} required /></label>
                    <button disabled={busy}>{text.create}</button>
                    {error === 'INVALID_OR_EXPIRED_LINK' && <button type="button" onClick={() => { setToken(''); setError(''); }}>{text.again}</button>}
                </form> : <>
                    <p>{text.inviteHelp}</p>
                    {sent ? <p role="status">{text.sent}</p> : <button disabled={busy} onClick={() => void submit()}>{text.invite}</button>}
                </>)}
            <a href={`https://github.com/CQMHV/loginflare/blob/main/docs/deployment${chinese ? '.zh-CN' : ''}.md`} target="_blank" rel="noreferrer">{text.docs}</a>
        </section>
    </main>;
}
