import { isSea, getAsset } from 'node:sea';
import { unpack } from './payload.mjs';
import { diagnostic } from './manage.mjs';
import { run } from './cli.mjs';

let data;
try {
    data = unpack(__PACKAGE_DATA__, __PACKAGE_DIGEST__);
    await run(data, process.argv.slice(2), isSea() ? getAsset('node-license', 'utf8') : '');
} catch (error) {
    console.error(JSON.stringify(data ? diagnostic(error) : {
        code: 'PACKAGE_INVALID', message: 'Cannot read the embedded package. Download and verify the release again.',
    }));
    process.exitCode = 1;
}
