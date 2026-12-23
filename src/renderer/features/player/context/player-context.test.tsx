// Queue-building and Connect routing of the player context.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    dispatcher: { play: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), skipToIndex: vi.fn() },
    fetchPlaylistSongsBatch: vi.fn(),
    getAlbumSongsById: vi.fn(),
    getPlaylistSongsById: vi.fn(),
    resolveLocal: vi.fn(),
    toast: { error: vi.fn(), hide: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('/@/renderer/features/peer-sync/controller/peer-dispatcher', () => ({
    peerDispatcher: mocks.dispatcher,
}));
vi.mock('/@/shared/components/toast/toast', () => ({ toast: mocks.toast }));
vi.mock('/@/renderer/cache/local-songs-by-item', () => ({
    resolveSongsByItemTypeLocal: mocks.resolveLocal,
}));
vi.mock('/@/renderer/features/player/utils', async (importOriginal) => ({
    ...(await importOriginal<typeof import('/@/renderer/features/player/utils')>()),
    fetchPlaylistSongsBatch: mocks.fetchPlaylistSongsBatch,
    getAlbumSongsById: mocks.getAlbumSongsById,
    getPlaylistSongsById: mocks.getPlaylistSongsById,
}));

// First, so the import cycle through the store barrel resolves completely.
import '/@/renderer/store';
import { controller } from '/@/renderer/api/controller';
import { setPagedFetchRetryBaseMsForTests } from '/@/renderer/api/paged-fetch';
import { useCacheStore } from '/@/renderer/cache/store';
import { remoteRowId } from '/@/renderer/features/jellyfin-remote-target/hooks/use-active-player-source';
import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';
import { PlayerProvider, usePlayer } from '/@/renderer/features/player/context/player-context';
import { useSettingsStore } from '/@/renderer/store';
import { useAuthStore } from '/@/renderer/store/auth.store';
import { usePlayerStoreBase } from '/@/renderer/store/player.store';
import { LibraryItem, Song, SongListSort, SortOrder } from '/@/shared/types/domain-types';
import { Play, PlayerShuffle } from '/@/shared/types/types';

const songs = (prefix: string, count: number): Song[] =>
    Array.from({ length: count }, (_, i) => ({
        _serverId: 'server-1',
        albumId: prefix,
        id: `${prefix}${i}`,
        name: `${prefix}${i}`,
    })) as Song[];

const queueIds = () =>
    usePlayerStoreBase
        .getState()
        .getQueue()
        .items.map((s) => s.id);

const queryClient = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
        <PlayerProvider>{children}</PlayerProvider>
    </QueryClientProvider>
);
const renderPlayer = () => renderHook(() => usePlayer(), { wrapper }).result.current;

const connect = () => {
    useAuthStore.setState({
        currentServer: { credential: 't', id: 'server-1', userId: 'u' } as never,
    });
    useRemoteTargetStore.getState().actions.setTarget({
        capabilities: [],
        deviceId: 'tv',
        deviceName: 'TV',
        sessionId: 'session-1',
    });
};

beforeEach(() => {
    useSettingsStore.getState().actions.setSettings({ general: { confirmQueueChanges: false } });
    usePlayerStoreBase.getState().addToQueueByType(songs('old', 2), Play.NOW);
});

afterEach(() => {
    vi.restoreAllMocks();
    Object.values({ ...mocks.dispatcher, ...mocks.toast }).forEach((fn) => fn.mockReset());
    useRemoteTargetStore.getState().actions.clearTarget();
    usePlayerStoreBase.getState().setShuffle(PlayerShuffle.NONE);
});

const playByFetch = async (id: string, itemType: LibraryItem, type: Play) => {
    const player = renderPlayer();
    await act(async () => player.addToQueueByFetch('server-1', [id], itemType, type));
};

const playPlaylist = () => {
    const all = songs('p', 120);
    mocks.fetchPlaylistSongsBatch.mockImplementation(async ({ limit, startIndex }) => ({
        items: all.slice(startIndex, startIndex + limit),
        totalRecordCount: all.length,
    }));
    mocks.getPlaylistSongsById.mockResolvedValue({ items: all });
    return playByFetch('p', LibraryItem.PLAYLIST, Play.NOW);
};

describe('playing a playlist', () => {
    it('pushes the whole playlist to a Connect target', async () => {
        connect();
        await playPlaylist();
        expect(mocks.dispatcher.play.mock.calls[0][1].itemIds).toHaveLength(120);
        expect(queueIds()).toEqual(['old0', 'old1']);
    });

    it('enqueues the whole playlist at once when shuffle is on', async () => {
        usePlayerStoreBase.getState().setShuffle(PlayerShuffle.TRACK);
        await playPlaylist();
        expect(mocks.fetchPlaylistSongsBatch).not.toHaveBeenCalled();
        expect(queueIds()).toHaveLength(120);
    });

    it('starts on the first batch and appends the rest otherwise', async () => {
        await playPlaylist();
        await vi.waitFor(() => expect(queueIds()).toHaveLength(120));
        expect(mocks.getPlaylistSongsById).not.toHaveBeenCalled();
    });
});

describe('playing a whole list', () => {
    const playList = (itemType: LibraryItem) => {
        localStorage.setItem('large_fetch_confirmation', 'true');
        const player = renderPlayer();
        const query = { sortBy: SongListSort.NAME, sortOrder: SortOrder.ASC };
        return act(async () => player.addToQueueByListQuery('server-1', query, itemType, Play.NOW));
    };
    const serve = (count: number, failing: (startIndex: number, limit: number) => boolean) => {
        const all = songs('l', count);
        return async ({ query: { limit, startIndex } }: any): Promise<any> => {
            if (failing(startIndex, limit)) throw new Error('Request failed');
            return { items: all.slice(startIndex, startIndex + limit), totalRecordCount: count };
        };
    };
    beforeEach(() => {
        queryClient.clear();
        setPagedFetchRetryBaseMsForTests(0);
    });

    it('gets every song from a server that is too slow for large pages', async () => {
        vi.spyOn(controller, 'getSongList').mockImplementation(
            serve(620, (_, limit) => limit > 100),
        );
        await playList(LibraryItem.SONG);
        expect(queueIds()).toHaveLength(620);
    });

    it.each([LibraryItem.SONG, LibraryItem.ALBUM])(
        'keeps the queue and reports it when part of a list of %ss is missing',
        async (itemType) => {
            const respond = serve(620, (startIndex) => startIndex > 0);
            vi.spyOn(controller, 'getSongList').mockImplementation(respond);
            vi.spyOn(controller, 'getAlbumList').mockImplementation(respond);
            mocks.getAlbumSongsById.mockResolvedValue({ items: songs('a', 1) });
            await playList(itemType);
            expect(queueIds()).toEqual(['old0', 'old1']);
            expect(mocks.toast.error).toHaveBeenCalledTimes(1);
        },
    );
});

describe('replacing the queue', () => {
    it('keeps the queue when there is nothing to play', async () => {
        mocks.getAlbumSongsById.mockResolvedValue({ items: [] });
        const player = renderPlayer();
        act(() => player.addToQueueByData([], Play.NOW));
        await playByFetch('a', LibraryItem.ALBUM, Play.SHUFFLE);
        expect(queueIds()).toEqual(['old0', 'old1']);
        expect(mocks.toast.warn).toHaveBeenCalledTimes(2);
    });

    it('keeps overlapping requests apart', async () => {
        mocks.getAlbumSongsById.mockImplementation(async ({ id }) => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return { items: songs(id[0], 1) };
        });
        const player = renderPlayer();
        await act(async () => {
            await Promise.all(
                ['a', 'b'].map((id) =>
                    player.addToQueueByFetch('server-1', [id], LibraryItem.ALBUM, Play.LAST),
                ),
            );
        });
        expect(queueIds()).toEqual(['old0', 'old1', 'a0', 'b0']);
    });

    it('plays the downloaded songs from the cache while offline', async () => {
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
        useCacheStore.setState({
            offlineAvailability: {
                ...useCacheStore.getState().offlineAvailability,
                songKeys: new Set(['server-1:a1']),
            },
        });
        mocks.resolveLocal.mockResolvedValue(songs('a', 3));
        await playByFetch('a', LibraryItem.ALBUM, Play.NOW);
        expect(queueIds()).toEqual(['a1']);
    });
});

describe('with a Connect target', () => {
    beforeEach(() => {
        connect();
        useRemoteTargetStore.getState().actions.setMirrored({
            nowPlayingItem: { duration: 60_000, id: 'x' } as Song,
            playState: {
                ...useRemoteTargetStore.getState().mirrored.playState,
                isPaused: true,
                positionMs: 20_000,
                volume: 98,
            },
            queue: songs('q', 3),
        });
    });

    it('skips from the position of the target, within the track', () => {
        const player = renderPlayer();
        player.mediaSkipForward(10);
        player.mediaSkipForward(100);
        player.mediaSkipBackward(500);
        expect(mocks.dispatcher.seek.mock.calls.map((call) => call[1])).toEqual([
            30_000, 59_000, 0,
        ]);
    });

    it('steps the volume of the target', () => {
        const player = renderPlayer();
        const local = usePlayerStoreBase.getState().player.volume;
        player.increaseVolume(5);
        player.decreaseVolume(5);
        expect(mocks.dispatcher.setVolume.mock.calls.map((call) => call[1])).toEqual([100, 95]);
        expect(usePlayerStoreBase.getState().player.volume).toBe(local);
    });

    it('jumps to the queue row that was clicked', () => {
        renderPlayer().mediaPlay(remoteRowId('q2', 2));
        expect(mocks.dispatcher.skipToIndex.mock.calls[0][1]).toBe(2);
    });
});
