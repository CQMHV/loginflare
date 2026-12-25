export const upstreamRepository = 'CQMHV/loginflare';
export const installerPlatforms = {
    'windows-x64': 'Windows · x64',
    'macos-arm64': 'macOS · Apple Silicon',
    'macos-x64': 'macOS · Intel',
    'linux-x64': 'Linux · x64',
    'linux-arm64': 'Linux · ARM64',
    portable: 'Node.js · 24+',
} as const;

export function installerName(version: string, platform: string): string {
    if (!stableVersion(version) || !Object.hasOwn(installerPlatforms, platform)) throw new Error('Invalid installer target.');
    const suffix = platform === 'portable' ? '.mjs' : `-${platform}${platform === 'windows-x64' ? '.exe' : ''}`;
    return `loginflare-${version}${suffix}`;
}

export function stableVersion(value: unknown): value is string {
    return typeof value === 'string' && /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(value);
}

export function newerVersion(target: string, current: string): boolean {
    if (!stableVersion(target) || !stableVersion(current)) return false;
    const parts = current.split('.').map(Number);
    for (const [index, part] of target.split('.').map(Number).entries()) {
        if (part !== parts[index]) return part > parts[index];
    }
    return false;
}

export type UpdateStatus = {
    currentVersion: string;
    currentCommit: string | null;
    status: 'available' | 'current' | 'unpublished' | 'unavailable';
    availableVersion: string | null;
    releaseUrl: string | null;
    workerName: string | null;
};
