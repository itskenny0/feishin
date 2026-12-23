import type { ServerListItem } from '/@/shared/types/domain-types';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    dbServerId: 'srv',
    hydrate: vi.fn(async () => undefined),
    pausedByUser: false,
}));

vi.mock('../db', () => ({
    getActiveCacheDbFor: (serverId: string) => (serverId === mocks.dbServerId ? {} : undefined),
}));
vi.mock('../sync', () => ({
    hydrate: mocks.hydrate,
    isHydrationPausedByUser: () => mocks.pausedByUser,
}));

import { useSyncRunner } from './use-sync-runner';

const SERVER = { id: 'srv', type: 'jellyfin', userId: 'u' } as ServerListItem;

beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.dbServerId = 'srv';
    mocks.hydrate.mockClear();
    mocks.pausedByUser = false;
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('useSyncRunner', () => {
    it("waits for this server's DB instead of spending an attempt on it", async () => {
        mocks.dbServerId = 'previous-server';
        const { result } = renderHook(() => useSyncRunner(SERVER));
        await advance(1_000);
        expect(mocks.hydrate).not.toHaveBeenCalled();
        expect(result.current.failureCount).toBe(0);

        mocks.dbServerId = 'srv';
        await advance(100);
        expect(mocks.hydrate).toHaveBeenCalledTimes(1);
    });

    it('keeps retrying in the background, at a slower pace', async () => {
        renderHook(() => useSyncRunner(SERVER, true));
        await advance(29_000);
        expect(mocks.hydrate).toHaveBeenCalledTimes(1);
        await advance(2_000);
        expect(mocks.hydrate).toHaveBeenCalledTimes(2);
    });

    it('does not resume a background sync the user paused', async () => {
        mocks.pausedByUser = true;
        renderHook(() => useSyncRunner(SERVER, true));
        await advance(3_600_000);
        expect(mocks.hydrate).toHaveBeenCalledTimes(1);
    });

    it('does not resume a background sync the user paused while it waited to retry', async () => {
        const { result } = renderHook(() => useSyncRunner(SERVER, true));
        await advance(1_000);
        expect(result.current.phase).toBe('retry-wait');

        mocks.pausedByUser = true;
        await advance(3_600_000);
        expect(mocks.hydrate).toHaveBeenCalledTimes(1);
        expect(result.current.phase).toBe('idle');
    });
});
