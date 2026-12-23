// albumQueries.list cache read: `limit: -1` is the controllers' "no limit"
// sentinel (the artist page asks for every album that way), so the cached
// page must not treat it as a slice end and drop the last album.

import type { CachedAlbum } from '/@/renderer/cache/types';

import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    db: {} as unknown,
    online: true,
    remoteDown: false,
}));

vi.mock('/@/renderer/cache/capability', () => ({ isCacheAvailableSync: () => true }));
vi.mock('/@/renderer/cache/db', () => ({
    getActiveCacheDb: () => mocks.db,
    getActiveCacheDbFor: () => mocks.db,
}));
vi.mock('/@/renderer/cache/music-folder-scope', () => ({ isMusicFolderScopeActive: () => false }));
vi.mock('/@/renderer/cache', async () => {
    const { filterAlbumsLocal } = await import('/@/renderer/cache/local-filter');
    const { resolveAlbumPage } = await import('/@/renderer/cache/grid-resolver');
    const { buildListSignature, getOrComputeSorted, loadAlbumsRows, storeSorted } =
        await import('/@/renderer/cache/local-cache');
    return {
        buildListSignature,
        cachedSwr: async (args: {
            apply?: (db: unknown, fresh: unknown) => Promise<void>;
            fromCache: (db: unknown) => Promise<unknown>;
            remote: (ctx: unknown) => Promise<unknown>;
        }) => {
            const cached = await args.fromCache(mocks.db);
            if (cached !== undefined) return cached;
            const fresh = await args.remote({});
            await args.apply?.(mocks.db, fresh);
            return fresh;
        },
        filterAlbumsLocal,
        getActiveCacheDb: () => mocks.db,
        getOrComputeSorted,
        loadAlbumsRows,
        markRowsChangedFromPage: () => undefined,
        markSearchDirty: () => undefined,
        pageRefsFromItems: () => [],
        readEntityCountFallback: () => undefined,
        readSnapshot: () => undefined,
        resolveAlbumPage,
        storeSorted,
        toCachedAlbumRow: (album: unknown) => album,
        toCachedSongRow: (song: unknown) => song,
    };
});
vi.mock('/@/renderer/api', () => ({
    api: {
        controller: {
            getAlbumDetail: async () => {
                if (mocks.remoteDown) {
                    mocks.online = false;
                    throw new Error('Network Error');
                }
                return { id: 'al', songCount: 4, songs: [{ id: 's1' }] };
            },
            getAlbumList: async () => undefined,
        },
    },
}));
vi.mock('/@/renderer/api/controller', () => ({ controller: {} }));
vi.mock('/@/renderer/api/utils-list-count', () => ({ getOptimizedListCount: vi.fn() }));
vi.mock('/@/renderer/lib/react-query', () => ({}));
vi.mock('/@/renderer/lib/network-status', () => ({ getIsOnline: () => mocks.online }));

import { resetRowCache } from '/@/renderer/cache/local-cache';
import { albumQueries } from '/@/renderer/features/albums/api/album-api';
import {
    AlbumListQuery,
    AlbumListResponse,
    AlbumListSort,
    SortOrder,
} from '/@/shared/types/domain-types';

const albumRow = (id: string): CachedAlbum =>
    ({
        __cachedAt: 0,
        AlbumArtistId: 'artist-1',
        DateLastSaved: '',
        GenreIds: [],
        Id: id,
        Payload: { albumArtists: [{ id: 'artist-1', name: 'A' }], id, name: id },
        SortName: id,
    }) as unknown as CachedAlbum;

// `rows` as the album table, in the shape local-cache reads it in batches.
const setRows = (rows: CachedAlbum[]) => {
    resetRowCache();
    mocks.db = {
        albums: {
            count: async () => rows.length,
            where: () => ({ above: () => ({ limit: () => ({ toArray: async () => rows }) }) }),
        },
        favorites: { where: () => ({ equals: () => ({ toArray: async () => [] }) }) },
    };
};

const runList = async (
    limit: number | undefined,
    startIndex = 0,
    query: Partial<AlbumListQuery> = {},
) => {
    const options = albumQueries.list({
        query: {
            limit,
            sortBy: AlbumListSort.NAME,
            sortOrder: SortOrder.ASC,
            startIndex,
            ...query,
        },
        serverId: 'server-1',
    });
    const queryFn = options.queryFn as unknown as (ctx: unknown) => Promise<AlbumListResponse>;
    return queryFn({ client: {}, signal: undefined });
};

describe('albumQueries.list cache pagination', () => {
    it('serves every album for limit -1', async () => {
        setRows(['a', 'b', 'c'].map(albumRow));
        const result = await runList(-1);
        expect(result.items.map((a) => a.id)).toEqual(['a', 'b', 'c']);
        expect(result.totalRecordCount).toBe(3);
    });

    it('still slices a positive limit', async () => {
        setRows(['a', 'b', 'c'].map(albumRow));
        const result = await runList(2, 1);
        expect(result.items.map((a) => a.id)).toEqual(['b', 'c']);
    });
});

describe('albumQueries.list RANDOM', () => {
    const random = { sortBy: AlbumListSort.RANDOM };
    const ids = (result: AlbumListResponse) => result.items.map((a) => a.id);

    it('reshuffles for a new first page and keeps later pages on that shuffle', async () => {
        const all = Array.from({ length: 40 }, (_, i) => `album-${i}`);
        setRows(all.map(albumRow));

        const previous = ids(await runList(20, 0, random));
        const first = ids(await runList(20, 0, random));
        const second = ids(await runList(20, 20, random));

        expect(first).not.toEqual(previous);
        expect([...first, ...second].sort()).toEqual([...all].sort());
    });
});

describe('albumQueries artist filter', () => {
    const runCount = (artistIds: string[]) => {
        const query = { artistIds, sortBy: AlbumListSort.NAME, sortOrder: SortOrder.ASC };
        const options = albumQueries.listCount({ query, serverId: 'server-1' });
        const queryFn = options.queryFn as unknown as (ctx: unknown) => Promise<unknown>;
        return queryFn({ client: {}, signal: undefined });
    };

    it('lists and counts guest credits, and treats an unknown artist as a miss', async () => {
        const guest = albumRow('guest');
        guest.Payload = { ...guest.Payload, artists: [{ id: 'artist-2' }] } as never;
        setRows([albumRow('own'), guest]);

        const appearsOn = await runList(-1, 0, { artistIds: ['artist-2'] });
        expect(appearsOn.items.map((a) => a.id)).toEqual(['guest']);
        expect(await runCount(['artist-2'])).toBe(1);
        expect(await runCount(['artist-1'])).toBe(2);
        expect(await runList(-1, 0, { artistIds: ['nobody'] })).toBeUndefined();
        expect(await runCount(['nobody'])).toBeUndefined();
    });
});

describe('albumQueries.listCount from the cache', () => {
    const count = async (query: Record<string, unknown>) => {
        const options = albumQueries.listCount({
            query: { sortBy: AlbumListSort.NAME, sortOrder: SortOrder.ASC, ...query } as never,
            serverId: 'server-1',
        });
        const queryFn = options.queryFn as unknown as (ctx: unknown) => Promise<number>;
        return queryFn({ client: {}, signal: undefined });
    };

    it('applies the year filter', async () => {
        const rows = ['a', 'b', 'c'].map(albumRow);
        rows[0].ProductionYear = 1999;
        setRows(rows);
        expect(await count({ maxYear: 1999, minYear: 1999 })).toBe(1);
    });

    it('does not answer zero favourites from an empty favourites table', async () => {
        setRows(['a'].map(albumRow));
        const options = albumQueries.listCount({
            query: { favorite: true, sortBy: AlbumListSort.NAME, sortOrder: SortOrder.ASC },
            serverId: 'server-1',
        });
        const queryFn = options.queryFn as unknown as (ctx: unknown) => Promise<unknown>;
        // Not 0: the cache defers to the (here empty) server mock.
        expect(await queryFn({ client: {}, signal: undefined })).toBeUndefined();
    });
});

const track = (n: number) => ({ Id: `s${n}`, IndexNumber: n, Payload: { id: `s${n}` } });

// An album row without a nested tracklist, plus `cached` rows in db.songs.
const detailDb = (cached: number, songCount = 4) => {
    const put = vi.fn();
    mocks.db = {
        albums: {
            bulkPut: put,
            get: async () => ({ Payload: { id: 'al', songCount } }),
        },
        songs: {
            bulkPut: async () => undefined,
            where: () => ({
                equals: () => ({
                    toArray: async () => Array.from({ length: cached }, (_, i) => track(i + 1)),
                }),
            }),
        },
    };
    return put;
};

const detailSongs = async (query: { id: string; limit?: number; startIndex?: number }) => {
    const options = albumQueries.detail({ query, serverId: 'server-1' });
    const queryFn = options.queryFn as unknown as (ctx: unknown) => Promise<{
        songs: { id: string }[];
    }>;
    return (await queryFn({ client: {}, signal: undefined })).songs.map((s) => s.id);
};

describe('albumQueries.detail from the cache', () => {
    it('does not serve a partial tracklist', async () => {
        detailDb(2);
        // The one-song server response, not the two cached rows.
        expect(await detailSongs({ id: 'al' })).toEqual(['s1']);
    });

    it('serves a partial tracklist once the server proves unreachable', async () => {
        detailDb(2);
        mocks.remoteDown = true;
        // The first request is what discovers the outage, the second reads it.
        expect(await detailSongs({ id: 'al' })).toEqual(['s1', 's2']);
        expect(await detailSongs({ id: 'al', limit: 1, startIndex: 1 })).toEqual(['s2']);
        mocks.online = true;
        mocks.remoteDown = false;
    });

    it('slices a paged read of a complete tracklist', async () => {
        detailDb(4);
        expect(await detailSongs({ id: 'al', limit: 2, startIndex: 2 })).toEqual(['s3', 's4']);
    });

    it('does not store one page as the album tracklist', async () => {
        const put = detailDb(0);
        await detailSongs({ id: 'al', limit: 1, startIndex: 0 });
        expect(put.mock.calls[0][0][0].songs).toBeUndefined();
    });
});
