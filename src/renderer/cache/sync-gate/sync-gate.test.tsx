// The gate must judge a server by its own hydration states: right after a switch
// the cache store still describes the previous server.

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sync-dashboard', () => ({ SyncDashboard: () => <div>dashboard</div> }));
vi.mock('./use-sync-runner', () => ({ useSyncRunner: () => ({}) }));
vi.mock('/@/renderer/layouts/window-bar', () => ({ WindowBar: () => null }));
vi.mock('/@/renderer/hooks/use-android-native', () => ({ useKeepAwakeWhile: () => {} }));

import { useCacheStore } from '../store';
import { GATE_ENTITIES } from './gate-state';
import { SyncGate } from './sync-gate';

import { useAuthStore } from '/@/renderer/store/auth.store';
import { useSettingsStore } from '/@/renderer/store/settings.store';

const completed = () => useSettingsStore.getState().localCache.firstSyncComplete?.next;

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    useSettingsStore.getState().actions.clearFirstSyncComplete('next');
    useAuthStore.setState({
        currentServer: { id: 'next', type: 'jellyfin', userId: 'u' } as never,
    });
    const { setCacheAvailable, setHydrationState } = useCacheStore.getState().actions;
    setCacheAvailable(true);
    for (const e of GATE_ENTITIES) setHydrationState(e, 'full');
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAuthStore.setState({ currentServer: null });
    useCacheStore.getState().actions.resetServerState();
});

describe('SyncGate', () => {
    it.each([
        ['another server', { serverId: 'previous', userId: 'u' }],
        ['another account', { serverId: 'next', userId: 'someone-else' }],
        ['no active server', undefined],
    ])('blocks while the full states belong to %s', (_name, activeServer) => {
        useCacheStore.getState().actions.setActiveServer(activeServer);
        render(<SyncGate>app</SyncGate>);
        expect(screen.queryByText('dashboard')).not.toBeNull();
        expect(completed()).toBeUndefined();
    });

    it('releases on its own full states and remembers it', () => {
        useCacheStore.getState().actions.setActiveServer({ serverId: 'next', userId: 'u' });
        render(<SyncGate>app</SyncGate>);
        expect(screen.queryByText('app')).not.toBeNull();
        expect(completed()).toMatchObject({ partial: false });
    });
});
