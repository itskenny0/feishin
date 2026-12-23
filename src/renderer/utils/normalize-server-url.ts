import { ServerListItem } from '/@/shared/types/domain-types';

export const normalizeServerUrl = (url: string) => {
    const trimmed = url.trim();
    // Remove trailing slash
    return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
};

// For URLs typed by a user: a URL without a scheme would be requested as a relative path.
export const normalizeInputUrl = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return trimmed;
    if (!/^https?:\/\//i.test(trimmed)) return 'http://' + trimmed.replace(/\/$/, '');
    // Only strip trailing slash when there's a host (not just a bare scheme)
    const withoutScheme = trimmed.replace(/^https?:\/\//i, '');
    if (!withoutScheme || withoutScheme === '/') return trimmed;
    return trimmed.replace(/\/$/, '');
};

export const getServerUrl = (
    server: null | ServerListItem | undefined,
    forceRemoteUrl?: boolean,
): string | undefined => {
    if (!server) {
        return undefined;
    }

    if (!forceRemoteUrl && !server.preferRemoteUrl) {
        return server.url;
    }

    if (!server.remoteUrl) {
        return server.url;
    }

    return server.remoteUrl;
};
