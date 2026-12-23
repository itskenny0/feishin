// Answers and list reads that began on one server and end after a switch must not
// reach the next server's database or lists. Real databases on fake-indexeddb.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    createFavorite: vi.fn(async () => undefined),
    getPlaylistDetail: vi.fn(),
}));

vi.mock('/@/renderer/api/controller', () => ({ controller: mocks }));

import { applyListPageToCache } from './apply-list-page';
import { isCacheAvailable } from './capability';
import { getActiveCacheDb, type LibraryCacheDb, openCacheDb, resetCacheDb } from './db';
import { resolveAlbumPage } from './grid-resolver';
import { loadAlbumsRows, resetRowCache } from './local-cache';
import { enqueueMutation } from './mutations';
import { searchAlbumsLocal } from './search';

import { cachePlaylist } from '/@/renderer/features/playlists/mutations/refresh-playlists';
import { readAllSongsFromCache } from '/@/renderer/features/songs/api/songs-api';
import { useAuthStore } from '/@/renderer/store/auth.store';
import { AlbumListSort, LibraryItem, SongListSort, SortOrder } from '/@/shared/types/domain-types';

const switchTo = async (id: string): Promise<LibraryCacheDb> => {
    useAuthStore.setState({ currentServer: { id, type: 'jellyfin', userId: 'u' } as never });
    return (await openCacheDb(id, 'u'))!;
};
const albumRow = (id: string) =>
    ({ GenreIds: [], Id: id, Payload: { id, name: `Album ${id}` }, SortName: id }) as never;
const albumPage = async () =>
    (
        await resolveAlbumPage({
            limit: 10,
            query: { sortBy: AlbumListSort.NAME, sortOrder: SortOrder.ASC, startIndex: 0 },
            startIndex: 0,
        })
    )?.items.map((album) => (album as { id: string }).id);

let dbA: LibraryCacheDb;
let dbB: LibraryCacheDb;

beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await isCacheAvailable();
    dbB = await switchTo('b');
    await dbB.albums.put(albumRow('b1'));
    dbA = await switchTo('a');
    await dbA.albums.put(albumRow('a1'));
});

afterEach(async () => {
    vi.restoreAllMocks();
    resetRowCache();
    useAuthStore.setState({ currentServer: null });
    await resetCacheDb('a', 'u');
    await resetCacheDb('b', 'u');
});

describe('server switch', () => {
    it("lists the new server's albums before the store has caught up", async () => {
        expect(await albumPage()).toEqual(['a1']);
        await switchTo('b');
        expect(await albumPage()).toEqual(['b1']);
    });

    it('a list read that outlives the switch does not reach the next lists', async () => {
        const overtaken = albumPage();
        await switchTo('b');
        await overtaken;
        await loadAlbumsRows(dbA);
        expect(await albumPage()).toEqual(['b1']);
    });

    it("searches the new server although the previous one's index was in use", async () => {
        expect(await searchAlbumsLocal('Album a1', 5)).toHaveLength(1);
        const overtaken = searchAlbumsLocal('Album a1', 5);
        await switchTo('b');
        await overtaken;
        expect((await searchAlbumsLocal('Album b1', 5)).map((a) => a.id)).toEqual(['b1']);
    });

    it("does not answer a play started on the previous server from the new one's songs", async () => {
        await dbB.songs.put({ Id: 's1', Payload: { id: 's1', name: 'On B' } } as never);
        await switchTo('b');
        const query = { sortBy: SongListSort.NAME, sortOrder: SortOrder.ASC };
        expect(await readAllSongsFromCache('b', query)).toHaveLength(1);
        // Undefined, not an empty list: the play then asks its own server.
        expect(await readAllSongsFromCache('a', query)).toBeUndefined();
        expect(await readAllSongsFromCache('a', { ...query, genreIds: ['g'] })).toBeUndefined();
    });

    it('drops a list page and a playlist of the previous server', async () => {
        mocks.getPlaylistDetail.mockResolvedValue({ id: 'p1', name: 'Made on A' });
        await switchTo('b');
        await applyListPageToCache(LibraryItem.ALBUM, [{ id: 'a2', name: 'A2' }], 'a');
        await cachePlaylist('a', 'p1');
        expect(await dbB.albums.count()).toBe(1);
        expect(await dbB.playlists.count()).toBe(0);

        await applyListPageToCache(LibraryItem.ALBUM, [{ id: 'b2', name: 'B2' }], 'b');
        await cachePlaylist('b', 'p1');
        expect(await dbB.albums.count()).toBe(2);
        expect(await dbB.playlists.count()).toBe(1);
    });

    it('delivers a favourite for a queued song of another server without caching it', async () => {
        await switchTo('b');
        const args = {
            apiClientProps: { serverId: 'a' },
            query: { id: ['a-song'], type: LibraryItem.SONG },
        };
        await enqueueMutation('createFavorite', args);
        await vi.waitFor(() => expect(mocks.createFavorite).toHaveBeenCalledWith(args));
        expect(getActiveCacheDb()).toBe(dbB);
        expect(await dbB.favorites.count()).toBe(0);
    });
});
