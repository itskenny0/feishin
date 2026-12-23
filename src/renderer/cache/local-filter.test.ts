// Pure-function contract tests for filterAlbumsLocal's favourite branch.
//
// These pin the exact behaviours the album-api fromCache guard relies on:
//
//  - `favorite: true` with NO favourite-ids Set provided → undefined
//    (the caller hasn't loaded favourites; fall back to the network).
//  - `favorite: true` with an EMPTY favourite-ids Set → an empty *response*
//    ({ items: [], totalRecordCount: 0 }), NOT undefined. This is the trap
//    behind the sidebar "Favourite albums" regression: the cache layer
//    above memoised that empty response under the favourite-filter
//    signature and served it as a hit, suppressing the remote fallback even
//    after the favourites sweep populated the table.
//  - `favorite: true` with a populated Set → only the favourited rows.

import type { CachedAlbum, CachedGenre, CachedSong } from '/@/renderer/cache/types';

import { describe, expect, it } from 'vitest';

import {
    filterAlbumsLocal,
    filterGenresLocal,
    filterPlaylistsLocal,
    filterSongsLocal,
} from '/@/renderer/cache/local-filter';
import { toCachedPlaylistRow } from '/@/renderer/cache/row-mappers';
import { ndNormalize } from '/@/shared/api/navidrome/navidrome-normalize';
import { ssNormalize } from '/@/shared/api/subsonic/subsonic-normalize';
import {
    AlbumListSort,
    GenreListSort,
    PlaylistListSort,
    SongListSort,
    SortOrder,
} from '/@/shared/types/domain-types';

const album = (id: string, name = id): CachedAlbum =>
    ({
        __cachedAt: 0,
        AlbumArtistId: 'artist-1',
        DateLastSaved: '',
        GenreIds: [],
        Id: id,
        Payload: { id, name } as never,
        ProductionYear: undefined,
        SortName: name,
    }) satisfies CachedAlbum;

const favouriteQuery = {
    favorite: true as const,
    sortBy: AlbumListSort.NAME,
    sortOrder: SortOrder.ASC,
    startIndex: 0,
};

describe('filterAlbumsLocal favourite branch', () => {
    const rows = [album('a'), album('b'), album('c')];

    it('returns undefined when favourites are required but no Set is supplied', () => {
        const out = filterAlbumsLocal({ query: favouriteQuery, rows });
        expect(out).toBeUndefined();
    });

    it('returns an EMPTY response (not undefined) when the favourites Set is empty', () => {
        // This is the load-bearing behaviour: an empty Set is "favourites are
        // known and there are none" as far as the pure filter is concerned,
        // so it yields a real (empty) response. The caching layer must NOT
        // treat this as a durable cache hit during a cold start, which is why
        // album-api now short-circuits to a miss when favorite:true and the
        // set is empty.
        const out = filterAlbumsLocal({
            favoriteAlbumIds: new Set<string>(),
            query: favouriteQuery,
            rows,
        });
        expect(out).toBeDefined();
        expect(out?.items).toEqual([]);
        expect(out?.totalRecordCount).toBe(0);
    });

    it('returns only the favourited rows when the Set is populated', () => {
        const out = filterAlbumsLocal({
            favoriteAlbumIds: new Set(['a', 'c']),
            query: favouriteQuery,
            rows,
        });
        expect(out?.items.map((i) => i.id)).toEqual(['a', 'c']);
        expect(out?.totalRecordCount).toBe(2);
    });
});

describe('filterAlbumsLocal searchTerm is diacritic-insensitive', () => {
    it('matches an accented name with an unaccented query (like the server)', () => {
        const rows = [album('1', 'Beyoncé'), album('2', 'Adele')];
        const out = filterAlbumsLocal({
            query: {
                searchTerm: 'beyonce',
                sortBy: AlbumListSort.NAME,
                sortOrder: SortOrder.ASC,
                startIndex: 0,
            },
            rows,
        });
        expect(out?.items.map((i) => i.id)).toEqual(['1']);
    });
});

describe('filterAlbumsLocal FAVORITED sort direction', () => {
    // 'b' is the favourite; 'a' and 'c' are not.
    const rows = [album('a'), album('b'), album('c')];
    const favoriteAlbumIds = new Set(['b']);

    it('puts favourites FIRST on DESC (the dropdown default) — matches the server', () => {
        // Regression: the cache encoded favourites-first then applyDirection
        // reversed on DESC, dumping favourites to the bottom while the network
        // showed them on top.
        const out = filterAlbumsLocal({
            favoriteAlbumIds,
            query: { sortBy: AlbumListSort.FAVORITED, sortOrder: SortOrder.DESC, startIndex: 0 },
            rows,
        });
        expect(out?.items[0]?.id).toBe('b');
    });

    it('puts favourites LAST on ASC', () => {
        const out = filterAlbumsLocal({
            favoriteAlbumIds,
            query: { sortBy: AlbumListSort.FAVORITED, sortOrder: SortOrder.ASC, startIndex: 0 },
            rows,
        });
        expect(out?.items[out.items.length - 1]?.id).toBe('b');
    });
});

describe('filterAlbumsLocal hasRating branch', () => {
    const rows = [album('a'), album('b'), album('c')];
    const ratingQuery = {
        hasRating: true as const,
        sortBy: AlbumListSort.NAME,
        sortOrder: SortOrder.ASC,
        startIndex: 0,
    };

    it('returns undefined when ratings are required but no Set is supplied (network fallback)', () => {
        const out = filterAlbumsLocal({ query: ratingQuery, rows });
        expect(out).toBeUndefined();
    });

    it('hasRating: true keeps only rated rows', () => {
        const out = filterAlbumsLocal({
            query: ratingQuery,
            ratedAlbumIds: new Set(['b']),
            rows,
        });
        expect(out?.items.map((i) => i.id)).toEqual(['b']);
        expect(out?.totalRecordCount).toBe(1);
    });

    it('hasRating: false keeps only unrated rows', () => {
        const out = filterAlbumsLocal({
            query: { ...ratingQuery, hasRating: false },
            ratedAlbumIds: new Set(['b']),
            rows,
        });
        expect(out?.items.map((i) => i.id)).toEqual(['a', 'c']);
        expect(out?.totalRecordCount).toBe(2);
    });
});

describe('filterGenresLocal sort', () => {
    const genre = (name: string, albumCount: number, songCount: number): CachedGenre => ({
        __cachedAt: 0,
        Id: name,
        Name: name,
        Payload: { albumCount, id: name, name, songCount } as never,
        SortName: name.toLowerCase(),
    });
    const rows = [genre('Rock', 5, 10), genre('Jazz', 9, 3), genre('Blues', 5, 40)];
    const ids = (sortBy: GenreListSort, sortOrder: SortOrder) =>
        filterGenresLocal({ query: { sortBy, sortOrder, startIndex: 0 }, rows })?.items.map(
            (i) => i.id,
        );

    it('sorts by album count with a name tiebreak in both directions', () => {
        expect(ids(GenreListSort.ALBUM_COUNT, SortOrder.ASC)).toEqual(['Blues', 'Rock', 'Jazz']);
        expect(ids(GenreListSort.ALBUM_COUNT, SortOrder.DESC)).toEqual(['Jazz', 'Blues', 'Rock']);
    });

    it('sorts by song count', () => {
        expect(ids(GenreListSort.SONG_COUNT, SortOrder.DESC)).toEqual(['Blues', 'Rock', 'Jazz']);
    });

    it('sorts by name', () => {
        expect(ids(GenreListSort.NAME, SortOrder.ASC)).toEqual(['Blues', 'Jazz', 'Rock']);
        expect(ids(GenreListSort.NAME, SortOrder.DESC)).toEqual(['Rock', 'Jazz', 'Blues']);
    });
});

describe('filterAlbumsLocal matches the Jellyfin server', () => {
    const base = { sortBy: AlbumListSort.NAME, sortOrder: SortOrder.ASC, startIndex: 0 };
    const credited = (id: string, payload: object, extra: Partial<CachedAlbum> = {}) => ({
        ...album(id),
        Payload: { id, name: id, ...payload } as never,
        ...extra,
    });

    it('matches an artist on every credit, so "Appears on" has rows', () => {
        const guest = { id: 'guest', name: 'Guest' };
        const rows = [
            album('own'),
            credited('second-album-artist', { albumArtists: [guest] }),
            credited('track-credit', { albumArtists: [], artists: [guest] }),
        ];
        const out = filterAlbumsLocal({ query: { ...base, artistIds: ['guest'] }, rows });
        expect(out?.items.map((i) => i.id)).toEqual(['second-album-artist', 'track-credit']);
    });

    it('sorts by release date within a year', () => {
        const rows = [
            credited('b', { releaseDate: '2020-11-01' }, { ProductionYear: 2020 }),
            credited('c', { releaseDate: '2020-02-01' }, { ProductionYear: 2020 }),
            credited('a', { releaseDate: '2021-01-01' }, { ProductionYear: 2021 }),
        ];
        const query = { ...base, sortBy: AlbumListSort.RELEASE_DATE };
        expect(filterAlbumsLocal({ query, rows })?.items.map((i) => i.id)).toEqual(['c', 'b', 'a']);
    });

    it('leaves sorts on values Jellyfin rows lack to the network', () => {
        for (const sortBy of [
            AlbumListSort.COMMUNITY_RATING,
            AlbumListSort.CRITIC_RATING,
            AlbumListSort.RECENTLY_PLAYED,
        ]) {
            const query = { ...base, sortBy };
            expect(filterAlbumsLocal({ query, rows: [album('a')] })).toBeUndefined();
        }
    });
});

describe('filterSongsLocal sorts', () => {
    const song = (Id: string, albumName: string, track: number, releaseDate: string): CachedSong =>
        ({
            AlbumId: albumName,
            Id,
            IndexNumber: track,
            ParentIndexNumber: 1,
            Payload: { album: albumName, albumArtistName: 'Artist', id: Id, name: Id, releaseDate },
        }) as unknown as CachedSong;
    const rows = [
        song('x2', 'X', 2, '2001-01-01'),
        song('y1', 'Y', 1, '1999-01-01'),
        song('x1', 'X', 1, '2001-01-01'),
        song('y2', 'Y', 2, '1999-01-01'),
    ];
    const ids = (sortBy: SongListSort) =>
        filterSongsLocal({
            query: { sortBy, sortOrder: SortOrder.ASC, startIndex: 0 },
            rows,
        })?.items.map((i) => i.id);

    it('keeps an artist sort album by album', () => {
        expect(ids(SongListSort.ALBUM_ARTIST)).toEqual(['x1', 'x2', 'y1', 'y2']);
    });

    it('sorts by release date, not album name', () => {
        expect(ids(SongListSort.RELEASE_DATE)).toEqual(['y1', 'y2', 'x1', 'x2']);
    });

    it('leaves the last-played sort to the network', () => {
        expect(ids(SongListSort.RECENTLY_PLAYED)).toBeUndefined();
    });
});

describe('filterPlaylistsLocal excludeSmartPlaylists', () => {
    it('drops only playlists with rules', () => {
        const rows = [
            { Id: 'plain', Payload: { id: 'plain', name: 'plain' } },
            { Id: 'smart', Payload: { id: 'smart', name: 'smart', rules: {} } },
        ] as never;
        const query = {
            excludeSmartPlaylists: true,
            sortBy: PlaylistListSort.NAME,
            sortOrder: SortOrder.ASC,
            startIndex: 0,
        };
        expect(filterPlaylistsLocal({ query, rows })?.items.map((i) => i.id)).toEqual(['plain']);
    });
});

// From the server response to the sorted list, so that no step in between can
// drop the date again.
describe('filterPlaylistsLocal recently updated', () => {
    const dates = {
        a: '2024-02-01T00:00:00Z',
        b: '2024-03-01T00:00:00Z',
        c: '2024-01-01T00:00:00Z',
    };
    const newestFirst = {
        sortBy: PlaylistListSort.UPDATED_AT,
        sortOrder: SortOrder.DESC,
        startIndex: 0,
    };

    it.each([
        [
            'Navidrome',
            (id: string, date: string) => ndNormalize.playlist({ id, updatedAt: date } as never),
        ],
        [
            'Subsonic',
            (id: string, date: string) => ssNormalize.playlist({ changed: date, id } as never),
        ],
    ])('lists the last changed %s playlist first', (_server, normalize) => {
        const rows = Object.entries(dates).map(([id, date]) =>
            toCachedPlaylistRow(normalize(id, date)),
        );
        const result = filterPlaylistsLocal({ query: newestFirst, rows });
        expect(result?.items.map((i) => i.id)).toEqual(['b', 'a', 'c']);
    });
});
