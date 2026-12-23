import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { getItemImageUrl, updateQueue } = vi.hoisted(() => {
    const updateQueue = vi.fn();
    (globalThis as any).window.api = { remote: { updateQueue } };
    return { getItemImageUrl: vi.fn(({ id }: { id: string }) => `cover-${id}`), updateQueue };
});

vi.mock('is-electron', () => ({ default: () => true }));
vi.mock('/@/renderer/components/item-image/item-image', () => ({ getItemImageUrl }));
vi.mock('/@/renderer/store/settings.store', () => ({
    useRemoteSettings: () => ({ enabled: true }),
}));
vi.mock('/@/renderer/store/player.store', () => {
    const song = { _uniqueId: 'u1', albumId: 'album-1', id: 'song-1', imageId: 'song-1' };
    return {
        subscribeCurrentTrack: () => () => {},
        subscribePlayerQueue: () => () => {},
        usePlayerStoreBase: {
            getState: () => ({ getCurrentSong: () => song, getQueue: () => ({ items: [song] }) }),
        },
    };
});

import { RemoteQueuePushHook } from './use-remote-queue-push';

describe('useRemoteQueuePush', () => {
    afterEach(() => vi.useRealTimers());

    it('marks the current track in the first push and uses the album cover', () => {
        vi.useFakeTimers();
        render(<RemoteQueuePushHook />);
        vi.advanceTimersByTime(250);
        expect(updateQueue).toHaveBeenCalledTimes(1);
        const [currentUniqueId, items] = updateQueue.mock.calls[0];
        expect(currentUniqueId).toBe('u1');
        expect(items[0].imageUrl).toBe('cover-album-1');
    });
});
