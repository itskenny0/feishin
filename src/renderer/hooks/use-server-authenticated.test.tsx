// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthState } from '/@/shared/types/types';

type Server = Record<string, unknown> & { id: string };

const mocks = vi.hoisted(() => ({
    albumCount: 0,
    authStore: undefined as any,
    getServerInfo: vi.fn(),
    getUserInfo: vi.fn(),
    localCache: { enabled: true, firstSyncComplete: {} as Record<string, unknown> },
    navigate: vi.fn(),
    toast: { error: vi.fn(), warn: vi.fn() },
}));

vi.mock('react-router', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('/@/i18n/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('/@/shared/components/toast/toast', () => ({ toast: mocks.toast }));
vi.mock('/@/renderer/utils/logger', () => ({
    logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('/@/renderer/api', () => ({
    api: { controller: { authenticate: vi.fn(), getUserInfo: mocks.getUserInfo } },
}));
vi.mock('/@/renderer/api/controller', () => ({
    controller: { getServerInfo: mocks.getServerInfo },
}));
vi.mock('/@/renderer/cache', () => ({
    awaitActiveCacheDb: async () => ({ albums: { count: async () => mocks.albumCount } }),
}));
vi.mock('/@/renderer/store', async () => {
    const { create } = await import('zustand');
    const store = create<any>((set, get) => ({
        actions: {
            setCurrentServer: (server: null | Server) => set({ currentServer: server }),
            updateServer: (id: string, args: Partial<Server>) =>
                set({ servers: { ...get().servers, [id]: { ...get().servers[id], ...args } } }),
        },
        currentServer: null,
        servers: {},
    }));
    mocks.authStore = store;
    return {
        getServerById: (id: string) => store.getState().servers[id] ?? null,
        useAuthStore: store,
        useAuthStoreActions: () => store((s: any) => s.actions),
        useCurrentServerId: () => store((s: any) => s.currentServer?.id ?? ''),
        useSettingsStore: { getState: () => ({ localCache: mocks.localCache }) },
    };
});

const server = (id: string, extra = {}): Server => ({
    credential: 'token',
    id,
    name: id,
    type: 'jellyfin',
    userId: 'user',
    username: 'user',
    version: '10',
    ...extra,
});

const select = (value: Server) =>
    mocks.authStore.setState((s: any) => ({
        currentServer: value,
        servers: { ...s.servers, [value.id]: value },
    }));

const renderAuth = async (value: Server) => {
    // A fresh module is a fresh app launch
    vi.resetModules();
    const { useServerAuthenticated } = await import('./use-server-authenticated');
    select(value);
    return renderHook(() => useServerAuthenticated());
};

const currentServerId = () => mocks.authStore.getState().currentServer?.id;
const httpError = (status: number) =>
    Object.assign(new Error('Failed to get user info'), { status });
// What the API clients throw on a transport failure in a German UI
const translatedNetworkError = () =>
    Object.assign(new Error('Ein Netzwerkfehler ist aufgetreten'), { code: 'ERR_NETWORK' });

describe('useServerAuthenticated', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.albumCount = 0;
        mocks.localCache = { enabled: true, firstSyncComplete: { synced: { at: 1 } } };
        mocks.getUserInfo.mockResolvedValue({ id: 'user', isAdmin: true, name: 'user' });
        mocks.getServerInfo.mockResolvedValue({ features: {}, id: 'synced', version: '11' });
    });

    it('is valid on the first render of a synced library and refreshes the server info', async () => {
        const { result } = await renderAuth(server('synced'));
        expect(result.current).toBe(AuthState.VALID);
        await waitFor(() =>
            expect(mocks.authStore.getState().servers.synced).toMatchObject({
                isAdmin: true,
                version: '11',
            }),
        );
        expect(result.current).toBe(AuthState.VALID);
    });

    it('waits for the server when the first sync has not completed', async () => {
        const { result } = await renderAuth(server('fresh'));
        expect(result.current).toBe(AuthState.LOADING);
        await waitFor(() => expect(result.current).toBe(AuthState.VALID));
    });

    it.each([
        ['a translated network error', translatedNetworkError],
        ['a 503', () => httpError(503)],
        ['an unexpected 404', () => httpError(404)],
    ])('keeps a synced library open after %s', async (_name, makeError) => {
        mocks.getUserInfo.mockImplementation(async () => Promise.reject(makeError()));
        const { result } = await renderAuth(server('synced'));
        await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
        expect(result.current).toBe(AuthState.VALID);
        expect(currentServerId()).toBe('synced');
        expect(mocks.navigate).not.toHaveBeenCalled();
    });

    it('signs out when the credentials are rejected in the background', async () => {
        mocks.getUserInfo.mockRejectedValue(httpError(403));
        const { result } = await renderAuth(server('synced'));
        await waitFor(() => expect(result.current).toBe(AuthState.INVALID));
        expect(currentServerId()).toBeUndefined();
    });

    it('falls back to a partly filled cache on a translated network error', async () => {
        mocks.albumCount = 5;
        mocks.getUserInfo.mockImplementation(async () => Promise.reject(translatedNetworkError()));
        const { result } = await renderAuth(server('fresh'));
        await waitFor(() => expect(result.current).toBe(AuthState.VALID));
        expect(mocks.toast.warn).toHaveBeenCalledOnce();
        expect(currentServerId()).toBe('fresh');
    });

    it('goes to the no-network screen without signing out when nothing is cached', async () => {
        mocks.getUserInfo.mockImplementation(async () => Promise.reject(httpError(502)));
        const { result } = await renderAuth(server('fresh'));
        await waitFor(() => expect(result.current).toBe(AuthState.INVALID));
        expect(mocks.navigate).toHaveBeenCalledWith('/no-network', { replace: true });
        expect(currentServerId()).toBe('fresh');
    });

    it('shows the loading state on a server switch and drops the late answer', async () => {
        let rejectFirst!: (error: Error) => void;
        mocks.getUserInfo.mockImplementationOnce(
            () => new Promise((_resolve, reject) => (rejectFirst = reject)),
        );
        const { result } = await renderAuth(server('synced'));
        mocks.localCache.firstSyncComplete.other = { at: 1 };

        let resolveSecond!: (info: unknown) => void;
        mocks.getUserInfo.mockImplementationOnce(
            () => new Promise((resolve) => (resolveSecond = resolve)),
        );
        act(() => select(server('other')));
        expect(result.current).toBe(AuthState.LOADING);

        await act(async () => rejectFirst(httpError(403)));
        expect(currentServerId()).toBe('other');
        expect(result.current).toBe(AuthState.LOADING);

        await act(async () => resolveSecond({ id: 'user', isAdmin: false }));
        await waitFor(() => expect(result.current).toBe(AuthState.VALID));
    });
});

describe('useServerAuthenticated with a saved password', () => {
    const localSettings = { passwordGet: vi.fn(), passwordRemove: vi.fn() };

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.localCache = { enabled: true, firstSyncComplete: { synced: { at: 1 } } };
        mocks.getUserInfo.mockRejectedValue(httpError(403));
        vi.doMock('is-electron', () => ({ default: () => true }));
        vi.stubGlobal('api', { localSettings });
    });

    afterEach(() => {
        vi.doUnmock('is-electron');
        vi.unstubAllGlobals();
    });

    it('keeps it when the keyring is locked, so that it could not be tried', async () => {
        localSettings.passwordGet.mockRejectedValue(new Error('Password encryption unavailable'));
        const { result } = await renderAuth(server('synced', { savePassword: true }));
        await waitFor(() => expect(result.current).toBe(AuthState.INVALID));
        expect(localSettings.passwordGet).toHaveBeenCalled();
        expect(localSettings.passwordRemove).not.toHaveBeenCalled();
        expect(mocks.toast.error).toHaveBeenCalledWith({ message: 'Failed to get user info' });
    });

    it('removes it when the server rejects it', async () => {
        localSettings.passwordGet.mockResolvedValue('old password');
        const { result } = await renderAuth(server('synced', { savePassword: true }));
        await waitFor(() => expect(result.current).toBe(AuthState.INVALID));
        expect(localSettings.passwordRemove).toHaveBeenCalledWith('synced');
    });
});
