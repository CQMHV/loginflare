import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { cloudflare, ensure } from './cloudflare.mjs';
import { apply, plan, readTarget, verify } from './manage.mjs';
import { summary } from './payload.mjs';
import { serve } from './server.mjs';

const usage = `Loginflare installer

  loginflare                          Open the installer in a local browser
  loginflare --no-open                Print the private local URL
  loginflare info                     Inspect the embedded package offline
  loginflare licenses                 Print redistribution notices
  loginflare plan   --account ID --worker NAME [--domain HOST --email EMAIL] [--media URL|off]
  loginflare apply  --account ID --worker NAME [same plan options] --confirm PLAN_PROOF
  loginflare verify --account ID --worker NAME

Use --domain and --email only to install or resume an installation.
For an update, omit both. Without --media the current delivery mode is preserved.
CLI operations read CLOUDFLARE_API_TOKEN from the environment. Never pass a token as an argument.`;

export function parse(args) {
    if (!args.length) return { command: 'open' };
    const [command, ...rest] = args;
    if (!rest.length && ['info', 'licenses', '--version', '--help', '--no-open'].includes(command)) return { command };
    ensure(['plan', 'apply', 'verify'].includes(command), 'INPUT', usage);
    const fields = ['--account', '--worker'];
    if (command !== 'verify') fields.push('--domain', '--email', '--media');
    if (command === 'apply') fields.push('--confirm');
    const options = {};
    for (let i = 0; i < rest.length; i += 2) {
        const field = rest[i], value = rest[i + 1];
        ensure(fields.includes(field) && value && !value.startsWith('--') && !Object.hasOwn(options, field.slice(2)), 'INPUT', usage);
        options[field.slice(2)] = field === '--media' && value === 'off' ? '' : value;
    }
    const { confirm, ...input } = options;
    ensure(command !== 'apply' || /^[a-f0-9]{64}$/.test(confirm ?? ''), 'CONFIRM', 'Pass the exact proof from plan using --confirm.');
    readTarget(input);
    return { command, input, confirm };
}

function openBrowser(url) {
    const [program, ...args] = process.platform === 'win32'
        ? [join(process.env.SystemRoot, 'System32', 'rundll32.exe'), 'url.dll,FileProtocolHandler', url]
        : [process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', url];
    const env = { ...process.env };
    delete env.CLOUDFLARE_API_TOKEN;
    const child = spawn(program, args, { env, shell: false, windowsHide: true, stdio: 'ignore' });
    child.on('error', () => console.error('Open the local URL in a browser on this computer.'));
    child.unref();
}

export async function run(data, args, runtimeLicense) {
    const { command, input, confirm } = parse(args);
    if (command === '--help') return console.log(usage);
    if (command === '--version') return console.log(data.version);
    if (command === 'info') return console.log(JSON.stringify(summary(data)));
    if (command === 'licenses') {
        const notices = data.assets.find((asset) => asset.path === 'assets/third-party-notices.txt');
        return console.log([...data.licenses, Buffer.from(notices.body, 'base64').toString(), runtimeLicense].filter(Boolean).join('\n\n'));
    }
    if (command === 'open' || command === '--no-open') {
        const { url } = await serve(data);
        console.log(`Loginflare ${data.version}\nKeep this local link private. It expires after 15 minutes of inactivity.\n${url}`);
        if (command === 'open') openBrowser(url);
        return;
    }
    const client = cloudflare(process.env.CLOUDFLARE_API_TOKEN, input.account);
    const result = command === 'plan' ? await plan(data, client, input)
        : command === 'verify' ? await verify(data, client, input)
        : await apply(data, client, input, confirm, { progress: (stage, name) => console.error(stage, name ?? '') });
    console.log(JSON.stringify(result));
}
