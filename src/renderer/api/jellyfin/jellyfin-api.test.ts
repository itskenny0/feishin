import axios, { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('/@/shared/components/toast/toast', () => ({ toast: { error: vi.fn() } }));
vi.mock('/@/renderer/store', async () => {
    const { useAuthStore } = await import('/@/renderer/store/auth.store');
    return { useAuthStore };
});

axios.defaults.adapter = async (config) => {
    throw new AxiosError(
        'HTTP 401',
        'ERR_BAD_REQUEST',
        config,
        {},
        {
            config,
            data: '',
            headers: new AxiosHeaders(),
            status: 401,
            statusText: '',
        },
    );
};

const { getDeviceLabel, jfApiClient } = await import('/@/renderer/api/jellyfin/jellyfin-api');
const { useAuthStore } = await import('/@/renderer/store/auth.store');

const server = {
    credential: 'token-a',
    id: 'a',
    name: 'A',
    type: 'jellyfin',
    url: 'http://a.local',
    userId: 'u1',
    username: 'me',
} as any;

const other = { ...server, credential: 'token-b', id: 'b', url: 'http://b.local' };

beforeEach(() => {
    useAuthStore.setState({ currentServer: server, serverList: { a: server, b: other } });
});

describe('Jellyfin 401 handling', () => {
    it('keeps the session when a login or another server answers 401', async () => {
        await jfApiClient({ server: null, url: 'http://b.local' }).authenticate({
            body: { Pw: 'typo', Username: 'me' },
        });
        await jfApiClient({ server: other }).getServerInfo();

        expect(useAuthStore.getState().currentServer?.credential).toBe('token-a');
    });

    it('signs out when the current token is rejected', async () => {
        await jfApiClient({ server }).getServerInfo();

        expect(useAuthStore.getState().currentServer).toBeNull();
    });
});

describe('getDeviceLabel', () => {
    const withHostname = (hostname: string) => {
        (window as any).api = { utils: { getHostname: () => hostname } };
        const label = getDeviceLabel();
        delete (window as any).api;
        return label;
    };

    it('stays usable as a header value for any computer name', () => {
        const base = getDeviceLabel();
        expect(withHostname('Кухня-PC "1"')).toBe(`${base} (-PC 1)`);
        expect(withHostname('电脑')).toBe(base);
    });
});
