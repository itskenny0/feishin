// Song lookups behind play / add to queue: what comes from the cache and what
// still goes to the server.

import 'fake-indexeddb/auto';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    cachedSongs: undefined as undefined | { id: string }[],
    db: undefined as unknown,
    getPlaylistSongList: vi.fn(),
    getSongList: vi.fn(),
}));

vi.mock('/@/renderer/api', () => ({
    api: {
        controller: {
            getPlaylistSongList: mocks.getPlaylistSongList,
            getSongList: mocks.getSongList,
        },
    },
}));
vi.mock('/@/renderer/cache/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('/@/renderer/cache/db')>()),
    getActiveCacheDbFor: () => mocks.db,
}));
vi.mock('/@/renderer/features/songs/api/songs-api', () => ({
    readAllSongsFromCache: async () => mocks.cachedSongs,
    songsQueries: {},
}));

import { setPagedFetchRetryBaseMsForTests } from '/@/renderer/api/paged-fetch';
import { LibraryCacheDb } from '/@/renderer/cache/db';
import {
    fetchPlaylistSongsBatch,
    getAlbumArtistSongsById,
    getGenreSongsById,
    getPlaylistSongsById,
} from '/@/renderer/features/player/utils';
import { Song } from '/@/shared/types/domain-types';

const queryClient = new QueryClient();
const args = { queryClient, serverId: 'server-1' };
const song = (id: string) => ({ id }) as Song;

let db: LibraryCacheDb;
beforeEach(async () => {
    db = new LibraryCacheDb('utils-fetch');
    await db.open();
    mocks.db = db;
});

afterEach(async () => {
    await db.delete();
    queryClient.clear();
    mocks.cachedSongs = undefined;
    vi.clearAllMocks();
});

describe('playlist songs', () => {
    it('reads each batch of a cached playlist without asking the server', async () => {
        await db.playlistSongs.bulkPut(
            ['p1', 'p2'].flatMap((PlaylistId) =>
                Array.from({ length: 700 }, (_, ListOrder) => ({
                    __cachedAt: 0,
                    ListOrder,
                    PlaylistId,
                    SongId: `${PlaylistId}-${ListOrder}`,
                    SongPayload: song(`${PlaylistId}-${ListOrder}`),
                })),
            ),
        );

        const batch = await fetchPlaylistSongsBatch({
            ...args,
            limit: 3,
            playlistId: 'p1',
            startIndex: 50,
        });
        expect(batch.items.map((s) => s.id)).toEqual(['p1-50', 'p1-51', 'p1-52']);
        expect(batch.totalRecordCount).toBe(700);

        const all = await getPlaylistSongsById({ ...args, id: 'p1' });
        expect(all.items.map((s) => s.id)).toEqual(
            Array.from({ length: 700 }, (_, i) => `p1-${i}`),
        );
        expect(mocks.getPlaylistSongList).not.toHaveBeenCalled();
    });

    it('falls back to the server for a playlist that is not cached', async () => {
        mocks.getPlaylistSongList.mockResolvedValue({ items: [song('x')], totalRecordCount: 1 });
        const { items } = await getPlaylistSongsById({ ...args, id: 'p9' });
        expect(items.map((s) => s.id)).toEqual(['x']);
    });
});

describe('getAlbumArtistSongsById', () => {
    it('answers from the cache without a request', async () => {
        mocks.cachedSongs = [song('a')];
        const { items } = await getAlbumArtistSongsById({ ...args, id: ['artist-1'] });
        expect(items.map((s) => s.id)).toEqual(['a']);
        expect(mocks.getSongList).not.toHaveBeenCalled();
    });

    it('returns a song shared by two artists once', async () => {
        mocks.getSongList.mockImplementation(async ({ query }) => ({
            items:
                query.albumArtistIds[0] === 'a1' ? [song('1'), song('2')] : [song('2'), song('3')],
        }));
        const { items } = await getAlbumArtistSongsById({ ...args, id: ['a1', 'a2'] });
        expect(items.map((s) => s.id)).toEqual(['1', '2', '3']);
    });

    it('retries a failed page smaller instead of cutting the list short', async () => {
        setPagedFetchRetryBaseMsForTests(0);
        mocks.getSongList.mockImplementation(async ({ query: { limit, startIndex } }) => {
            if (limit > 100) throw new Error('timeout');
            return {
                items: Array.from({ length: Math.min(limit, 150 - startIndex) }, (_, i) =>
                    song(`s${startIndex + i}`),
                ),
            };
        });
        const { items } = await getAlbumArtistSongsById({ ...args, id: ['a1'] });
        expect(items).toHaveLength(150);
    });

    it('fails instead of returning a list that was cut short', async () => {
        setPagedFetchRetryBaseMsForTests(0);
        mocks.getSongList.mockImplementation(async ({ query: { limit, startIndex } }) => {
            if (startIndex > 0) throw new Error('timeout');
            return { items: Array.from({ length: limit }, (_, i) => song(`s${i}`)) };
        });
        await expect(getAlbumArtistSongsById({ ...args, id: ['a1'] })).rejects.toThrow('timeout');
    });
});

describe('getGenreSongsById', () => {
    it('returns a song tagged with two of the genres once', async () => {
        mocks.cachedSongs = [song('1'), song('2')];
        const { items } = await getGenreSongsById({ ...args, id: ['g1', 'g2'] });
        expect(items.map((s) => s.id)).toEqual(['1', '2']);
    });
});
