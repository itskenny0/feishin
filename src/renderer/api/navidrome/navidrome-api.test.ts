// Session handling of the Navidrome client, against a fake server plugged in as
// the axios adapter.

import axios, { AxiosError, AxiosHeaders, InternalAxiosRequestConfig } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const localSettings = {
        passwordGet: vi.fn(async (): Promise<null | string> => 'secret'),
        passwordRemove: vi.fn(),
    };
    (globalThis as any).window.api = { localSettings };
    return { localSettings, toastError: vi.fn() };
});

vi.mock('is-electron', () => ({ default: () => true }));
vi.mock('/@/shared/components/toast/toast', () => ({ toast: { error: mocks.toastError } }));
vi.mock('/@/renderer/store', async () => {
    const { getServerById, useAuthStore } = await import('/@/renderer/store/auth.store');
    return { getServerById, useAuthStore };
});

type Reply = { data?: unknown; headers?: Record<string, string>; status: number };
const respond = vi.fn<(config: InternalAxiosRequestConfig) => Promise<Reply> | Reply>();
axios.defaults.adapter = async (config) => {
    const reply = await respond(config);
    const response = {
        config,
        data: reply.data ?? {},
        headers: new AxiosHeaders(reply.headers),
        status: reply.status,
        statusText: '',
    };
    if (reply.status < 300) return response;
    throw new AxiosError(`HTTP ${reply.status}`, 'ERR_BAD_RESPONSE', config, {}, response);
};

const { ndApiClient } = await import('/@/renderer/api/navidrome/navidrome-api');
const { useAuthStore } = await import('/@/renderer/store/auth.store');

const LIMITED_FAIL_MS = 1100;
let seq = 0;
let serverId = '';
const current = () => useAuthStore.getState().currentServer;

const isLogin = (config: InternalAxiosRequestConfig) => !!config.url?.endsWith('/auth/login');
const tokenOf = (config: InternalAxiosRequestConfig) =>
    String(config.headers.get('x-nd-authorization'));
const logins = () => respond.mock.calls.filter(([config]) => isLogin(config)).length;
const getPlaylist = (server = current()!) =>
    ndApiClient({ server }).getPlaylistDetail({ params: { id: 'p1' } });

beforeEach(() => {
    vi.clearAllMocks();
    respond.mockReset();
    // Module state is keyed by server id, so each test gets its own server.
    serverId = `srv-${(seq += 1)}`;
    const server = {
        credential: 'u=me',
        id: serverId,
        name: 'ND',
        ndCredential: 'old',
        savePassword: true,
        type: 'navidrome',
        url: 'http://nd.local',
        userId: 'u1',
        username: 'me',
    } as any;
    useAuthStore.setState({ currentServer: server, serverList: { [serverId]: server } });
});

const loginReply: Reply = {
    data: { subsonicSalt: 's', subsonicToken: 't', token: 'new' },
    status: 200,
};

describe('Navidrome automatic sign-in', () => {
    it('signs in once for concurrent expired requests and retries them with the new token', async () => {
        respond.mockImplementation(async (config) => {
            if (isLogin(config)) {
                await new Promise((resolve) => setTimeout(resolve, 50));
                return loginReply;
            }
            return { status: tokenOf(config) === 'Bearer new' ? 200 : 401 };
        });

        const results = await Promise.all(Array.from({ length: 8 }, () => getPlaylist()));

        expect(results.map((res) => res.status)).toEqual(Array(8).fill(200));
        expect(logins()).toBe(1);
        expect(current()?.ndCredential).toBe('new');
    });

    it.each([429, 503])(
        'keeps the session and saved password when sign-in returns %i',
        async (status) => {
            respond.mockImplementation((config) => ({ status: isLogin(config) ? status : 401 }));

            await getPlaylist();
            await new Promise((resolve) => setTimeout(resolve, LIMITED_FAIL_MS));

            expect(mocks.localSettings.passwordRemove).not.toHaveBeenCalled();
            expect(current()?.id).toBe(serverId);
        },
    );

    it('signs out when the server rejects the saved password', async () => {
        respond.mockReturnValue({ status: 401 });

        await getPlaylist();
        await vi.waitFor(() => expect(current()).toBeNull(), { timeout: 3000 });

        expect(mocks.localSettings.passwordRemove).toHaveBeenCalledWith(serverId);
    });

    it('keeps the session and saved password when the password store is locked', async () => {
        mocks.localSettings.passwordGet.mockRejectedValueOnce(new Error('locked'));
        respond.mockReturnValue({ status: 401 });

        expect((await getPlaylist()).status).toBe(401);
        await new Promise((resolve) => setTimeout(resolve, LIMITED_FAIL_MS));

        expect(mocks.localSettings.passwordRemove).not.toHaveBeenCalled();
        expect(current()?.id).toBe(serverId);
    });

    it('ignores a failed login to another server', async () => {
        respond.mockReturnValue({ status: 401 });

        const res = await ndApiClient({ server: null, url: 'http://other.local' }).authenticate({
            body: { password: 'typo', username: 'me' },
        });
        await new Promise((resolve) => setTimeout(resolve, LIMITED_FAIL_MS));

        expect(res.status).toBe(401);
        expect(logins()).toBe(1);
        expect(current()?.id).toBe(serverId);
    });
});

describe.each([
    ['deleted', () => useAuthStore.getState().actions.deleteServer(serverId)],
    ['signed out', () => useAuthStore.getState().actions.logout()],
])('Navidrome replies after the server was %s', (_name, end) => {
    const expectNoSession = () => {
        const entry = useAuthStore.getState().serverList[serverId];
        expect(entry?.ndCredential).toBeUndefined();
        expect(entry === undefined || entry.id === serverId).toBe(true);
        expect(current()).toBeNull();
    };

    it('ignores a refreshed token', async () => {
        respond.mockImplementation(() => {
            end();
            return { headers: { 'x-nd-authorization': 'late' }, status: 200 };
        });
        await getPlaylist();
        expectNoSession();
    });

    it.each([200, 401])('ignores a sign-in that ended with %i', async (status) => {
        respond.mockImplementation((config) => {
            if (!isLogin(config)) return { status: 401 };
            end();
            return status === 200 ? loginReply : { status };
        });
        await getPlaylist();
        await new Promise((resolve) => setTimeout(resolve, LIMITED_FAIL_MS));
        expectNoSession();
    });
});

describe('Navidrome requests', () => {
    it('stores a refreshed token at most once a minute', async () => {
        let n = 0;
        respond.mockImplementation(() => ({
            headers: { 'x-nd-authorization': `t${(n += 1)}` },
            status: 200,
        }));
        await getPlaylist();
        await getPlaylist();
        expect(current()?.ndCredential).toBe('t1');
    });

    it('sends every id of a large removal', async () => {
        respond.mockReturnValue({ status: 200 });
        const ids = Array.from({ length: 1500 }, (_, i) => String(i));

        await ndApiClient({ server: current() }).removeFromPlaylist({
            params: { id: 'p1' },
            query: { id: ids },
        });

        expect(respond.mock.calls[0][0].params.id).toEqual(ids);
    });
});
