// Favourite-filtered song-artist list: the favourites sweep stores artist
// favourites under 'AlbumArtist' only, and the grid page resolver reads that
// bucket. The empty-state probe (useArtistListQuery) and the grid count
// (artistsQueries.artistListCount) read 'Artist', which only holds
// in-session toggles - so the favourite filter showed "No artists yet" or a
// truncated list.

import { beforeEach, describe, expect, it, vi } from 'vitest';

interface CapturedArgs {
    fromCache: (db: unknown) => Promise<unknown>;
}

vi.mock('/@/renderer/cache', async () => {
    const { cacheFavoriteCount, filterAlbumArtistsLocal, filterArtistsLocal } =
        await import('/@/renderer/cache/local-filter');
    return {
        cachedSwr: (args: CapturedArgs) => args.fromCache(mocks.db),
        cacheFavoriteCount,
        filterAlbumArtistsLocal,
        filterArtistsLocal,
        loadAlbumArtistsRows: (db: any) => db.artists.where('Kind').equals('AlbumArtist').toArray(),
        loadArtistsRows: (db: any) => db.artists.where('Kind').equals('Artist').toArray(),
        markRowsChangedFromPage: vi.fn(),
        markSearchDirty: vi.fn(),
        pageRefsFromItems: vi.fn(),
        readSnapshot: () => undefined,
        snapshotSwr: vi.fn(),
        toCachedArtistRow: vi.fn(),
        toCachedSongRow: vi.fn(),
        // Hand the hook's options back so the test can drive fromCache.
        useCachedQuery: (args: CapturedArgs) => args,
    };
});
vi.mock('/@/renderer/api', () => ({ api: { controller: {} } }));
vi.mock('/@/renderer/api/controller', () => ({ controller: {} }));
vi.mock('/@/renderer/api/utils-list-count', () => ({ getOptimizedListCount: vi.fn() }));
vi.mock('/@/renderer/lib/react-query', () => ({}));
vi.mock('/@/renderer/lib/network-status', () => ({ getIsOnline: () => mocks.online }));

const mocks = vi.hoisted(() => ({ db: undefined as unknown, online: true }));

import {
    artistsQueries,
    readArtistFavoriteSongsFromCache,
    readTopSongsFromCache,
} from '/@/renderer/features/artists/api/artists-api';
import { useArtistListQuery } from '/@/renderer/features/artists/queries/artists-queries';
import { ArtistListSort, SortOrder } from '/@/shared/types/domain-types';

const artistRow = (id: string) => ({
    __cachedAt: 0,
    DateLastSaved: '',
    Id: id,
    Kind: 'Artist',
    Name: id,
    Payload: { id, name: id },
    SortName: id,
});

const favorite = (id: string, ItemType: string) => ({
    __cachedAt: 0,
    IsFavorite: true,
    ItemId: id,
    ItemType,
    PlayCount: 0,
});

const makeDb = () => {
    const artists = ['a1', 'a2', 'a3'].map(artistRow);
    // What the favourites sweep writes: album-artist favourites, one of which
    // ('only-album-artist') has no song-artist row.
    const favorites = [
        favorite('a1', 'AlbumArtist'),
        favorite('a2', 'AlbumArtist'),
        favorite('only-album-artist', 'AlbumArtist'),
    ];
    return {
        artists: {
            where: () => ({
                equals: (kind: string) => {
                    const rows = artists.filter((a) => a.Kind === kind);
                    return {
                        primaryKeys: async () => rows.map((a) => a.Id),
                        toArray: async () => rows,
                    };
                },
            }),
        },
        favorites: {
            where: () => ({
                equals: (kind: string) => ({
                    toArray: async () => favorites.filter((f) => f.ItemType === kind),
                }),
            }),
        },
    };
};

const favoriteQuery = {
    favorite: true,
    sortBy: ArtistListSort.NAME,
    sortOrder: SortOrder.ASC,
    startIndex: 0,
};

beforeEach(() => {
    mocks.db = makeDb();
});

describe('favourite-filtered artist list reads the swept favourites bucket', () => {
    it('useArtistListQuery counts the favourite artists', async () => {
        const args = useArtistListQuery({
            query: { ...favoriteQuery, limit: 1 },
            serverId: 'server-1',
        }) as unknown as CapturedArgs;
        const result = (await args.fromCache(mocks.db)) as { totalRecordCount: number };
        expect(result.totalRecordCount).toBe(2);
    });

    it('artistListCount matches the list (favourites that are song artists)', async () => {
        const options = artistsQueries.artistListCount({
            query: favoriteQuery,
            serverId: 'server-1',
        });
        const queryFn = options.queryFn as unknown as (ctx: unknown) => Promise<number>;
        expect(await queryFn({ client: {}, signal: undefined })).toBe(2);
    });

    it('artistListCount for non-favourites subtracts only matching artists', async () => {
        const options = artistsQueries.artistListCount({
            query: { ...favoriteQuery, favorite: false },
            serverId: 'server-1',
        });
        const queryFn = options.queryFn as unknown as (ctx: unknown) => Promise<number>;
        expect(await queryFn({ client: {}, signal: undefined })).toBe(1);
    });
});

const countArtists = async (query: Record<string, unknown>) => {
    const options = artistsQueries.artistListCount({
        query: { ...favoriteQuery, favorite: undefined, ...query },
        serverId: 'server-1',
    });
    const queryFn = options.queryFn as unknown as (ctx: unknown) => Promise<number | undefined>;
    return queryFn({ client: {}, signal: undefined });
};

describe('artist list count applies the list filters', () => {
    it('leaves a role or library filter to the server', async () => {
        expect(await countArtists({ role: 'composer' })).toBeUndefined();
        expect(await countArtists({ musicFolderId: 'lib' })).toBeUndefined();
    });

    it('combines the search term with the favourite filter', async () => {
        expect(await countArtists({ favorite: true, searchTerm: 'a2' })).toBe(1);
        expect(await countArtists({ favorite: true, searchTerm: 'a3' })).toBe(0);
    });
});

const song = (id: string, artists: string[], albumArtists: string[], playCount = 0) => ({
    Id: id,
    Payload: {
        albumArtists: albumArtists.map((a) => ({ id: a })),
        artists: artists.map((a) => ({ id: a })),
        id,
        playCount,
    },
});

const songsDb = (rows: ReturnType<typeof song>[], favoriteIds: string[]) =>
    ({
        favorites: {
            where: () => ({
                equals: () => ({
                    toArray: async () => favoriteIds.map((id) => favorite(id, 'Song')),
                }),
            }),
        },
        songs: {
            bulkGet: async (ids: string[]) => ids.map((id) => rows.find((r) => r.Id === id)),
            count: async () => rows.length,
            where: () => ({ equals: () => ({ toArray: async () => rows }) }),
        },
    }) as never;

describe('artist favourite songs from the cache', () => {
    const query = { artistId: 'x', type: 'favorite' as const };
    const rows = [
        song('own', ['x'], ['x']),
        song('featured', ['y', 'x'], ['y']),
        song('second-album-artist', ['y'], ['y', 'x']),
        song('other', ['y'], ['y']),
    ];

    it('includes favourites the artist only appears on', async () => {
        const db = songsDb(rows, ['own', 'featured', 'second-album-artist', 'other']);
        const result = await readArtistFavoriteSongsFromCache(db, query);
        expect(result?.items.map((s) => s.id)).toEqual(['own', 'featured', 'second-album-artist']);
    });

    it('asks the server when nothing matches and some favourites are not cached', async () => {
        const db = songsDb(rows, ['other', 'not-cached']);
        expect(await readArtistFavoriteSongsFromCache(db, query)).toBeUndefined();
    });
});

describe('artist top songs from the cache', () => {
    const rows = [song('a', ['x'], ['x'], 1), song('b', ['x'], ['x'], 5)];
    const read = (type: 'community' | 'personal') =>
        readTopSongsFromCache(songsDb(rows, []), { artist: 'X', artistId: 'x', type });

    it('leaves the community ranking to the server while online', async () => {
        mocks.online = true;
        expect(await read('community')).toBeUndefined();
        expect((await read('personal'))?.items.map((s) => s.id)).toEqual(['b', 'a']);
    });

    it('approximates it by play count when offline', async () => {
        mocks.online = false;
        expect((await read('community'))?.items.map((s) => s.id)).toEqual(['b', 'a']);
        mocks.online = true;
    });
});
