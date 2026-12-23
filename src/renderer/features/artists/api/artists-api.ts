import { queryOptions } from '@tanstack/react-query';

import { api } from '/@/renderer/api';
import { controller } from '/@/renderer/api/controller';
import { queryKeys } from '/@/renderer/api/query-keys';
import { getOptimizedListCount } from '/@/renderer/api/utils-list-count';
import {
    cachedSwr,
    filterAlbumArtistsLocal,
    filterArtistsLocal,
    LibraryCacheDb,
    loadAlbumArtistsRows,
    loadArtistsRows,
    putArtistRows,
    readSnapshot,
    snapshotSwr,
    toCachedArtistRow,
    toCachedSongRow,
} from '/@/renderer/cache';
import { markRowsChangedFromPage, pageRefsFromItems } from '/@/renderer/cache/local-cache';
import { orCacheWhenUnreachable } from '/@/renderer/features/shared/api/or-cache-when-unreachable';
import { getIsOnline } from '/@/renderer/lib/network-status';
import { QueryHookArgs } from '/@/renderer/lib/react-query';
import {
    AlbumArtistDetailQuery,
    AlbumArtistDetailResponse,
    AlbumArtistInfoQuery,
    AlbumArtistInfoResponse,
    AlbumArtistListQuery,
    AlbumArtistListResponse,
    AlbumArtistListSort,
    ArtistListQuery,
    ArtistListResponse,
    ArtistListSort,
    FavoriteSongListQuery,
    ListCountQuery,
    SongListResponse,
    TopSongListQuery,
    TopSongListResponse,
} from '/@/shared/types/domain-types';

// Offline approximation of an artist's top songs: every cached song by the
// artist ranked by playCount. The server's community ranking can't be
// reproduced, so while online that one always comes from the server.
export const readTopSongsFromCache = async (
    db: LibraryCacheDb,
    query: TopSongListQuery,
): Promise<TopSongListResponse | undefined> => {
    if (!query?.artistId) return undefined;
    if (query.type !== 'personal' && getIsOnline()) return undefined;
    const rows = await db.songs.where('AlbumArtistId').equals(query.artistId).toArray();
    if (rows.length === 0) return undefined;
    const items = rows
        .map((r) => r.Payload)
        .sort((a, b) => (b.playCount ?? 0) - (a.playCount ?? 0))
        .slice(0, query.limit ?? 20);
    return { items, startIndex: 0, totalRecordCount: items.length };
};

// Every cached favorite song crediting the artist. Approximate offline: the live
// query uses server-side ranking we can't reproduce. The 'rating' variant ranks
// by star rating, which the favorites table can't reproduce at all, so leave
// that one to the network.
export const readArtistFavoriteSongsFromCache = async (
    db: LibraryCacheDb,
    query: FavoriteSongListQuery,
): Promise<SongListResponse | undefined> => {
    if (!query?.artistId || query.type === 'rating') return undefined;
    const favs = await db.favorites.where('ItemType').equals('Song').toArray();
    // Start from the favorites, not the AlbumArtistId index: the server also
    // matches track artists and second album artists.
    const rows = await db.songs.bulkGet(favs.filter((f) => f.IsFavorite).map((f) => f.ItemId));
    const items = rows.flatMap((row) => {
        const song = row?.Payload;
        if (!song) return [];
        const credited = [...(song.artists ?? []), ...(song.albumArtists ?? [])];
        return credited.some((a) => a.id === query.artistId) ? [song] : [];
    });
    if (items.length === 0 && (rows.includes(undefined) || (await db.songs.count()) === 0)) {
        return undefined;
    }
    return { items, startIndex: 0, totalRecordCount: items.length };
};

// The list pages come from filter*Local, so the count applies the same filters.
// undefined means the cache can't answer (role, library, custom filters).
const readArtistCountFromCache = async (
    db: LibraryCacheDb,
    kind: 'AlbumArtist' | 'Artist',
    query: ListCountQuery<AlbumArtistListQuery> | ListCountQuery<ArtistListQuery>,
): Promise<number | undefined> => {
    if (query.musicFolderId || ('role' in query && query.role)) return undefined;
    if (query._custom && Object.keys(query._custom).length > 0) return undefined;

    if (!query.searchTerm && query.favorite === undefined) {
        const count = await db.artists.where('Kind').equals(kind).count();
        return count > 0 ? count : undefined;
    }

    const rows = await (kind === 'Artist' ? loadArtistsRows(db) : loadAlbumArtistsRows(db));
    if (rows.length === 0) return undefined;

    // Both kinds share the 'AlbumArtist' favorites bucket, the only one the
    // favorites sweep writes.
    const favRows = await db.favorites.where('ItemType').equals('AlbumArtist').toArray();
    const favoriteArtistIds = new Set(favRows.filter((f) => f.IsFavorite).map((f) => f.ItemId));
    // A zero from a favorites table that was never filled is not authoritative.
    if (query.favorite === true && !rows.some((r) => favoriteArtistIds.has(r.Id))) {
        return undefined;
    }

    const args = { favoriteArtistIds, query: { ...query, limit: undefined, startIndex: 0 }, rows };
    const result =
        kind === 'Artist'
            ? filterArtistsLocal(args as Parameters<typeof filterArtistsLocal>[0])
            : filterAlbumArtistsLocal(args as Parameters<typeof filterAlbumArtistsLocal>[0]);
    return result?.totalRecordCount ?? undefined;
};

export const artistsQueries = {
    albumArtistDetail: (args: QueryHookArgs<AlbumArtistDetailQuery>) => {
        const key = queryKeys.albumArtists.detail(args.serverId, args.query);
        return queryOptions({
            initialData: () => readSnapshot<AlbumArtistDetailResponse>(key),
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<AlbumArtistDetailResponse>({
                    apply: async (db, fresh) => {
                        if (!fresh) return;
                        await putArtistRows(db, [toCachedArtistRow(fresh, 'AlbumArtist')], true);
                    },
                    ctx,
                    fromCache: async (db) => {
                        if (!args.query?.id) return undefined;
                        const row = await db.artists.get(args.query.id);
                        return (row?.Payload ?? undefined) as AlbumArtistDetailResponse | undefined;
                    },
                    queryKey: key,
                    remote: ({ signal }) =>
                        api.controller.getAlbumArtistDetail({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: args.query,
                        }) as Promise<AlbumArtistDetailResponse>,
                }),
            queryKey: key,
            ...args.options,
        });
    },
    albumArtistInfo: (args: QueryHookArgs<AlbumArtistInfoQuery>) => {
        const key = queryKeys.albumArtists.info(args.serverId, args.query);
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                snapshotSwr<AlbumArtistInfoResponse | null>({
                    ctx,
                    queryKey: key,
                    remote: ({ signal }) =>
                        api.controller.getAlbumArtistInfo?.({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: args.query,
                        }) ?? Promise.resolve(null),
                }),
            queryKey: key,
            ...args.options,
        });
    },
    albumArtistList: (args: QueryHookArgs<AlbumArtistListQuery>) => {
        const key = queryKeys.albumArtists.list(args.serverId, args.query);
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<AlbumArtistListResponse>({
                    apply: async (db, fresh) => {
                        const items = fresh?.items ?? [];
                        if (items.length > 0) {
                            await putArtistRows(
                                db,
                                items.map((a) => toCachedArtistRow(a, 'AlbumArtist')),
                            );
                            markRowsChangedFromPage('artists', pageRefsFromItems(items));
                        }
                    },
                    ctx,
                    fromCache: async (db) => {
                        const rows = await loadAlbumArtistsRows(db);
                        if (rows.length === 0) return undefined;
                        const needsFavorites =
                            args.query.favorite !== undefined ||
                            args.query.sortBy === AlbumArtistListSort.FAVORITED;
                        let favoriteArtistIds: Set<string> | undefined;
                        if (needsFavorites) {
                            const favRows = await db.favorites
                                .where('ItemType')
                                .equals('AlbumArtist')
                                .and((r) => r.IsFavorite)
                                .toArray();
                            favoriteArtistIds = new Set(favRows.map((r) => r.ItemId));
                        }
                        return (
                            filterAlbumArtistsLocal({
                                favoriteArtistIds,
                                query: args.query,
                                rows,
                            }) ?? undefined
                        );
                    },
                    queryKey: key,
                    remote: ({ signal }) =>
                        api.controller.getAlbumArtistList({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: args.query,
                        }) as Promise<AlbumArtistListResponse>,
                }),
            queryKey: key,
            ...args.options,
        });
    },
    albumArtistListCount: (args: QueryHookArgs<ListCountQuery<AlbumArtistListQuery>>) => {
        const key = queryKeys.albumArtists.count(
            args.serverId,
            Object.keys(args.query).length === 0 ? undefined : args.query,
        );
        return queryOptions({
            gcTime: 1000 * 60 * 60,
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<number>({
                    ctx,
                    fromCache: (db) => readArtistCountFromCache(db, 'AlbumArtist', args.query),
                    queryKey: key,
                    remote: async ({ signal }) => {
                        const optimizedCount = await getOptimizedListCount<
                            ListCountQuery<AlbumArtistListQuery>,
                            AlbumArtistListQuery,
                            { totalRecordCount: null | number }
                        >({
                            client: ctx.client,
                            listQueryFn: controller.getAlbumArtistList,
                            listQueryKeyFn: queryKeys.albumArtists.list,
                            query: args.query,
                            serverId: args.serverId,
                            signal,
                        });

                        if (optimizedCount !== null) return optimizedCount;

                        return api.controller.getAlbumArtistListCount({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: args.query,
                        });
                    },
                }),
            queryKey: key,
            staleTime: 1000 * 60 * 60,
            ...args.options,
        });
    },
    artistList: (args: QueryHookArgs<ArtistListQuery>) => {
        const key = queryKeys.artists.list(args.serverId, args.query);
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<ArtistListResponse>({
                    apply: async (db, fresh) => {
                        const items = fresh?.items ?? [];
                        if (items.length > 0) {
                            await putArtistRows(
                                db,
                                items.map((a) => toCachedArtistRow(a, 'Artist')),
                            );
                            markRowsChangedFromPage('artists', pageRefsFromItems(items));
                        }
                    },
                    ctx,
                    fromCache: async (db) => {
                        const rows = await loadArtistsRows(db);
                        if (rows.length === 0) return undefined;
                        const needsFavorites =
                            args.query.favorite !== undefined ||
                            args.query.sortBy === ArtistListSort.FAVORITED;
                        let favoriteArtistIds: Set<string> | undefined;
                        if (needsFavorites) {
                            // Jellyfin stores song-artist favorites under
                            // the 'AlbumArtist' bucket — same underlying
                            // record shared between both artist kinds.
                            const favRows = await db.favorites
                                .where('ItemType')
                                .equals('AlbumArtist')
                                .and((r) => r.IsFavorite)
                                .toArray();
                            favoriteArtistIds = new Set(favRows.map((r) => r.ItemId));
                        }
                        return (
                            filterArtistsLocal({
                                favoriteArtistIds,
                                query: args.query,
                                rows,
                            }) ?? undefined
                        );
                    },
                    queryKey: key,
                    remote: ({ signal }) =>
                        api.controller.getArtistList({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: args.query,
                        }) as Promise<ArtistListResponse>,
                }),
            queryKey: key,
            ...args.options,
        });
    },
    artistListCount: (args: QueryHookArgs<ListCountQuery<ArtistListQuery>>) => {
        const key = queryKeys.artists.count(
            args.serverId,
            Object.keys(args.query).length === 0 ? undefined : args.query,
        );
        return queryOptions({
            gcTime: 1000 * 60 * 60,
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<number>({
                    ctx,
                    fromCache: (db) => readArtistCountFromCache(db, 'Artist', args.query),
                    queryKey: key,
                    remote: async ({ signal }) => {
                        const optimizedCount = await getOptimizedListCount<
                            ListCountQuery<ArtistListQuery>,
                            ArtistListQuery,
                            { totalRecordCount: null | number }
                        >({
                            client: ctx.client,
                            listQueryFn: controller.getArtistList,
                            listQueryKeyFn: queryKeys.artists.list,
                            query: args.query,
                            serverId: args.serverId,
                            signal,
                        });

                        if (optimizedCount !== null) return optimizedCount;

                        return api.controller
                            .getArtistList({
                                apiClientProps: { serverId: args.serverId, signal },
                                query: { ...args.query, limit: 1, startIndex: 0 },
                            })
                            .then((result) => result?.totalRecordCount ?? 0);
                    },
                }),
            queryKey: key,
            staleTime: 1000 * 60 * 60,
            ...args.options,
        });
    },
    favoriteSongs: (args: QueryHookArgs<FavoriteSongListQuery>) => {
        const key = queryKeys.albumArtists.favoriteSongs(args.serverId, args.query);
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<SongListResponse>({
                    apply: async (db, fresh) => {
                        const items = fresh?.items ?? [];
                        if (items.length > 0) {
                            await db.songs.bulkPut(items.map(toCachedSongRow));
                        }
                    },
                    ctx,
                    fromCache: (db) => readArtistFavoriteSongsFromCache(db, args.query),
                    queryKey: key,
                    remote: ({ signal }) =>
                        api.controller.getFavoriteSongs({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: args.query,
                        }) as Promise<SongListResponse>,
                }),
            queryKey: key,
            ...args.options,
        });
    },
    topSongs: (args: QueryHookArgs<TopSongListQuery>) => {
        const key = queryKeys.albumArtists.topSongs(args.serverId, args.query);
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<TopSongListResponse>({
                    apply: async (db, fresh) => {
                        const items = fresh?.items ?? [];
                        if (items.length > 0) {
                            await db.songs.bulkPut(items.map(toCachedSongRow));
                        }
                    },
                    ctx,
                    fromCache: (db) => readTopSongsFromCache(db, args.query),
                    queryKey: key,
                    remote: ({ signal }) =>
                        orCacheWhenUnreachable(
                            args.serverId,
                            api.controller.getTopSongs({
                                apiClientProps: { serverId: args.serverId, signal },
                                query: args.query,
                            }) as Promise<TopSongListResponse>,
                            (db) => readTopSongsFromCache(db, args.query),
                        ),
                }),
            queryKey: key,
            ...args.options,
        });
    },
};
