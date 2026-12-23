import { queryOptions } from '@tanstack/react-query';

import { api } from '/@/renderer/api';
import { controller } from '/@/renderer/api/controller';
import { queryKeys } from '/@/renderer/api/query-keys';
import { getOptimizedListCount } from '/@/renderer/api/utils-list-count';
import {
    cachedSwr,
    cacheFavoriteCount,
    filterSongsLocal,
    LibraryCacheDb,
    loadSongsRows,
    markRowsChangedFromPage,
    pageRefsFromItems,
    readEntityCountFallback,
    readSnapshot,
    snapshotSwr,
    toCachedSongRow,
} from '/@/renderer/cache';
import { getActiveCacheDbFor } from '/@/renderer/cache/db';
import { isMusicFolderScopeActive } from '/@/renderer/cache/music-folder-scope';
import { QueryHookArgs } from '/@/renderer/lib/react-query';
import { logger } from '/@/renderer/utils/logger';
import {
    AlbumRadioQuery,
    ArtistRadioQuery,
    GetQueueQuery,
    ListCountQuery,
    RandomSongListQuery,
    SimilarSongsQuery,
    Song,
    SongDetailQuery,
    SongListQuery,
    SongListResponse,
    SongListSort,
} from '/@/shared/types/domain-types';

// Filters only the full local-filter pass can answer (no index count).
const hasSongRowFilter = (q: ListCountQuery<SongListQuery>): boolean =>
    Boolean(
        q.searchTerm ||
        q.artistIds?.length ||
        q.genreIds?.length ||
        q.minYear !== undefined ||
        q.maxYear !== undefined ||
        q.hasRating !== undefined ||
        q.musicFolderId ||
        (q._custom && Object.keys(q._custom).length > 0),
    );

// The song list's pages come from the local filter (resolveSongPage), so its
// count must too: a shortcut that drops a filter shows phantom rows that
// sync-first never corrects. Index counts only when nothing else narrows.
const readSongCountFromCache = async (
    db: LibraryCacheDb,
    q: ListCountQuery<SongListQuery>,
): Promise<number | undefined> => {
    const albumId = q.albumIds?.length === 1 ? q.albumIds[0] : undefined;
    const albumArtistId = q.albumArtistIds?.length === 1 ? q.albumArtistIds[0] : undefined;

    if (!hasSongRowFilter(q) && !q.albumIds && !q.albumArtistIds) {
        if (q.favorite === undefined) {
            const count = await db.songs.count();
            return count > 0 ? count : undefined;
        }
        // Favourite-only: keeps the offline favourites list populated.
        const favRows = await db.favorites.where('ItemType').equals('Song').toArray();
        return cacheFavoriteCount({
            favorite: q.favorite,
            favoriteCount: favRows.filter((f) => f.IsFavorite).length,
            totalCount: q.favorite ? 0 : await db.songs.count(),
        });
    }

    if (!hasSongRowFilter(q) && q.favorite === undefined) {
        if (albumId && !q.albumArtistIds) {
            const count = await db.songs.where('AlbumId').equals(albumId).count();
            return count > 0 ? count : undefined;
        }
        if (albumArtistId && !q.albumIds) {
            const count = await db.songs.where('AlbumArtistId').equals(albumArtistId).count();
            return count > 0 ? count : undefined;
        }
    }

    const rows = albumId
        ? await db.songs.where('AlbumId').equals(albumId).toArray()
        : albumArtistId
          ? await db.songs.where('AlbumArtistId').equals(albumArtistId).toArray()
          : await loadSongsRows(db);
    if (rows.length === 0) return undefined;

    const favRows =
        q.favorite !== undefined || q.hasRating !== undefined
            ? await db.favorites.where('ItemType').equals('Song').toArray()
            : [];
    return (
        filterSongsLocal({
            favoriteSongIds:
                q.favorite !== undefined
                    ? new Set(favRows.filter((f) => f.IsFavorite).map((f) => f.ItemId))
                    : undefined,
            query: { ...q, limit: undefined, startIndex: 0 },
            ratedSongIds:
                q.hasRating !== undefined
                    ? new Set(
                          favRows
                              .filter((f) => typeof f.Rating === 'number' && f.Rating > 0)
                              .map((f) => f.ItemId),
                      )
                    : undefined,
            rows,
        })?.totalRecordCount ?? undefined
    );
};

// Picks the cheapest Dexie index available (the shared in-memory rows when
// there is none), then hands the row set to the shared local-filter pipeline so
// search/sort/pagination matches what the network would return.
const readSongListFromCache = async (
    db: LibraryCacheDb,
    query: SongListQuery,
): Promise<SongListResponse | undefined> => {
    let rows;
    if (query.albumIds?.length === 1) {
        rows = await db.songs.where('AlbumId').equals(query.albumIds[0]).toArray();
    } else if (query.albumArtistIds?.length === 1) {
        rows = await db.songs.where('AlbumArtistId').equals(query.albumArtistIds[0]).toArray();
    } else {
        rows = await loadSongsRows(db);
    }
    if (rows.length === 0) return undefined;

    let favoriteSongIds: Set<string> | undefined;
    if (query.favorite !== undefined || query.sortBy === SongListSort.FAVORITED) {
        const favs = await db.favorites.where('ItemType').equals('Song').toArray();
        favoriteSongIds = new Set(favs.filter((f) => f.IsFavorite).map((f) => f.ItemId));
        // Favourites are swept after songs: none cached yet is a miss, not an empty list.
        if (query.favorite === true && favoriteSongIds.size === 0) return undefined;
    }
    return filterSongsLocal({ favoriteSongIds, query, rows });
};

/**
 * Every cached song matching the query in a single pass, or undefined when the
 * cache can't answer. For callers that need the whole list: paging
 * `songsQueries.list` filters and sorts the full library again for every page
 * (and reshuffles it under a random sort).
 */
export const readAllSongsFromCache = async (
    serverId: string,
    query: Omit<SongListQuery, 'limit' | 'startIndex'>,
): Promise<Song[] | undefined> => {
    const db = getActiveCacheDbFor(serverId);
    if (!db || isMusicFolderScopeActive()) return undefined;
    try {
        return (await readSongListFromCache(db, { ...query, limit: undefined, startIndex: 0 }))
            ?.items;
    } catch (err) {
        logger.warn('Reading songs from the cache failed', { error: (err as Error)?.message });
        return undefined;
    }
};

export const songsQueries = {
    // Radio, random picks and the saved queue must not repeat an earlier answer,
    // so those four are never cached (no snapshot, no initialData, staleTime 0).
    albumRadio: (args: QueryHookArgs<AlbumRadioQuery>) => {
        const key = queryKeys.songs.albumRadio(args.serverId, args.query);
        return queryOptions({
            queryFn: ({ signal }) =>
                api.controller.getAlbumRadio({
                    apiClientProps: { serverId: args.serverId, signal },
                    query: {
                        albumId: args.query.albumId,
                        count: args.query.count ?? 20,
                    },
                }) as Promise<Song[]>,
            queryKey: key,
            retry: false,
            staleTime: 0,
            ...args.options,
        });
    },
    artistRadio: (args: QueryHookArgs<ArtistRadioQuery>) => {
        const key = queryKeys.songs.artistRadio(args.serverId, args.query);
        return queryOptions({
            queryFn: ({ signal }) =>
                api.controller.getArtistRadio({
                    apiClientProps: { serverId: args.serverId, signal },
                    query: {
                        artistId: args.query.artistId,
                        count: args.query.count ?? 20,
                    },
                }) as Promise<Song[]>,
            queryKey: key,
            retry: false,
            staleTime: 0,
            ...args.options,
        });
    },
    detail: (args: QueryHookArgs<SongDetailQuery>) => {
        const key = queryKeys.songs.detail(args.serverId, args.query);
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<Song>({
                    apply: async (db, fresh) => {
                        if (!fresh) return;
                        await db.songs.put(toCachedSongRow(fresh));
                    },
                    ctx,
                    fromCache: async (db) => {
                        if (!args.query?.id) return undefined;
                        const row = await db.songs.get(args.query.id);
                        return row?.Payload;
                    },
                    queryKey: key,
                    remote: ({ signal }) =>
                        api.controller.getSongDetail({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: args.query,
                        }) as Promise<Song>,
                }),
            queryKey: key,
            ...args.options,
        });
    },
    getQueue: (args: QueryHookArgs<GetQueueQuery>) => {
        const key = queryKeys.player.fetch({ serverId: args.serverId, type: 'queue' });
        return queryOptions({
            queryFn: ({ signal }) =>
                api.controller.getPlayQueue({
                    apiClientProps: { serverId: args.serverId, signal },
                }),
            queryKey: key,
            retry: false,
            staleTime: 0,
        });
    },
    list: (args: QueryHookArgs<SongListQuery>, imageSize?: number) => {
        const key = queryKeys.songs.list(args.serverId, { ...args.query, imageSize });
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<SongListResponse>({
                    apply: async (db, fresh) => {
                        const items = fresh?.items ?? [];
                        if (items.length > 0) {
                            await db.songs.bulkPut(items.map(toCachedSongRow));
                            markRowsChangedFromPage('songs', pageRefsFromItems(items));
                        }
                    },
                    ctx,
                    fromCache: (db) => readSongListFromCache(db, args.query),
                    queryKey: key,
                    remote: ({ signal }) =>
                        controller.getSongList({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: { ...args.query, imageSize },
                        }) as Promise<SongListResponse>,
                }),
            queryKey: key,
            ...args.options,
        });
    },
    listCount: (args: QueryHookArgs<ListCountQuery<SongListQuery>>) => {
        const key = queryKeys.songs.count(
            args.serverId,
            Object.keys(args.query).length === 0 ? undefined : args.query,
        );
        // A query with no row-narrowing filter can be answered by the exact,
        // sweep-maintained store count — seed it synchronously so the grid
        // doesn't suspend on a cold COUNT (perf fix #3). Filtered queries only
        // seed from the snapshot; the queryFn computes the real count.
        const q = args.query;
        const isUnfilteredSongCount =
            !hasSongRowFilter(q) && !q.albumIds && !q.albumArtistIds && q.favorite === undefined;
        return queryOptions({
            gcTime: 1000 * 60 * 60,
            initialData: (() =>
                isUnfilteredSongCount
                    ? readEntityCountFallback(key, 'songs')
                    : readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<number>({
                    ctx,
                    fromCache: (db) => readSongCountFromCache(db, args.query),
                    queryKey: key,
                    remote: async ({ signal }) => {
                        const optimizedCount = await getOptimizedListCount<
                            ListCountQuery<SongListQuery>,
                            SongListQuery,
                            { totalRecordCount: null | number }
                        >({
                            client: ctx.client,
                            listQueryFn: controller.getSongList,
                            listQueryKeyFn: queryKeys.songs.list,
                            query: args.query,
                            serverId: args.serverId,
                            signal,
                        });

                        if (optimizedCount !== null) return optimizedCount;

                        return api.controller.getSongListCount({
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
    random: (args: QueryHookArgs<RandomSongListQuery>) => {
        const key = queryKeys.songs.randomSongList(args.serverId, args.query);
        return queryOptions({
            queryFn: ({ signal }) =>
                api.controller.getRandomSongList({
                    apiClientProps: { serverId: args.serverId, signal },
                    query: args.query,
                }) as Promise<SongListResponse>,
            queryKey: key,
            retry: false,
            staleTime: 0,
            ...args.options,
        });
    },
    similar: (args: QueryHookArgs<SimilarSongsQuery>) => {
        const key = queryKeys.songs.similar(args.serverId, args.query);
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                snapshotSwr<Song[]>({
                    ctx,
                    queryKey: key,
                    remote: ({ signal }) =>
                        api.controller.getSimilarSongs({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: {
                                count: args.query.count ?? 50,
                                songId: args.query.songId,
                            },
                        }) as Promise<Song[]>,
                }),
            queryKey: key,
            ...args.options,
        });
    },
};
