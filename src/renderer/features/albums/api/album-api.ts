import { queryOptions } from '@tanstack/react-query';

import { api } from '/@/renderer/api';
import { controller } from '/@/renderer/api/controller';
import { queryKeys } from '/@/renderer/api/query-keys';
import { getOptimizedListCount } from '/@/renderer/api/utils-list-count';
import {
    buildListSignature,
    cachedSwr,
    filterAlbumsLocal,
    getOrComputeSorted,
    LibraryCacheDb,
    loadAlbumsRows,
    readEntityCountFallback,
    readSnapshot,
    storeSorted,
    toCachedAlbumRow,
} from '/@/renderer/cache';
import {
    applyAlbumDetail,
    isFullyUnfilteredCountQuery,
    readAlbumCountFromCache,
    readAlbumDetailFromCache,
} from '/@/renderer/features/albums/queries/albums-queries';
import { orCacheWhenUnreachable } from '/@/renderer/features/shared/api/or-cache-when-unreachable';
import { QueryHookArgs } from '/@/renderer/lib/react-query';
import {
    AlbumDetailQuery,
    AlbumDetailResponse,
    AlbumListQuery,
    AlbumListResponse,
    AlbumListSort,
    ListCountQuery,
} from '/@/shared/types/domain-types';

// NOTE: for component-level hook usage prefer the cache-aware wrappers in
// `/@/renderer/features/albums/queries/albums-queries.ts`. The factories
// below remain for cross-feature consumers (the player queue, the home
// page, the sidebar favorites, route preloaders) that compose
// queryOptions directly via `queryClient.fetchQuery` / `prefetchQuery` or
// hand the options object to a generic list-loader. Keeping both paths
// available means we don't have to migrate every external consumer at the
// same time the in-feature components move onto cached hooks.
export const albumQueries = {
    detail: (args: QueryHookArgs<AlbumDetailQuery>) => {
        const key = queryKeys.albums.detail(args.serverId, args.query);
        const readCached = async (db: LibraryCacheDb) => {
            const { id, limit, startIndex = 0 } = args.query ?? {};
            if (!id) return undefined;
            // The un-paged key, so the snapshot fallback inside is never a
            // single page.
            const album = await readAlbumDetailFromCache(
                db,
                id,
                queryKeys.albums.detail(args.serverId, { id }),
            );
            if (!album || limit === undefined) return album;
            return { ...album, songs: album.songs?.slice(startIndex, startIndex + limit) };
        };
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<AlbumDetailResponse>({
                    apply: (db, fresh) =>
                        applyAlbumDetail(db, fresh, args.query?.limit !== undefined),
                    ctx,
                    fromCache: readCached,
                    queryKey: key,
                    remote: ({ signal }) =>
                        orCacheWhenUnreachable(
                            args.serverId,
                            api.controller.getAlbumDetail({
                                apiClientProps: { serverId: args.serverId, signal },
                                query: args.query,
                            }) as Promise<AlbumDetailResponse>,
                            readCached,
                        ),
                }),
            queryKey: key,
            ...args.options,
        });
    },
    list: (args: QueryHookArgs<AlbumListQuery>) => {
        const key = queryKeys.albums.list(
            args.serverId,
            args.query,
            args.query?.artistIds?.length === 1 ? args.query?.artistIds[0] : undefined,
        );
        return queryOptions({
            initialData: (() => readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<AlbumListResponse>({
                    apply: async (db, fresh) => {
                        const items = fresh?.items ?? [];
                        if (items.length > 0) {
                            await db.albums.bulkPut(items.map(toCachedAlbumRow));
                        }
                    },
                    ctx,
                    fromCache: async (db) => {
                        // Serve every list consumer (the artist page, sidebar
                        // favourites, ...) from the shared row cache, through
                        // the memo of previously sorted results.
                        const sig = buildListSignature(
                            `${db.name}:albums:list`,
                            (args.query ?? {}) as unknown as Record<string, unknown>,
                        );

                        const compute = async () => {
                            const rows = await loadAlbumsRows(db);
                            if (rows.length === 0) return undefined;
                            let favoriteAlbumIds: Set<string> | undefined;
                            const needsFavorites =
                                args.query?.favorite !== undefined ||
                                args.query?.sortBy === AlbumListSort.FAVORITED;
                            if (needsFavorites) {
                                const favs = await db.favorites
                                    .where('ItemType')
                                    .equals('Album')
                                    .toArray();
                                favoriteAlbumIds = new Set(
                                    favs.filter((f) => f.IsFavorite).map((f) => f.ItemId),
                                );
                                // Favourites are swept AFTER the albums table
                                // (see sync/hydrate.ts ordering), and on a
                                // cold start `db.favorites` is briefly empty.
                                // A `favorite:true` filter against an empty
                                // favourites set yields zero rows - but
                                // `filterAlbumsLocal` returns an empty
                                // *response* (not undefined), so without this
                                // guard the empty list would be memoised under
                                // the favourite-filter signature and served as
                                // a cache hit, suppressing the remote fallback.
                                // Nothing invalidates that poisoned entry when
                                // the favourites sweep later lands, so the
                                // sidebar "Favourite albums" section stayed
                                // permanently empty. Treat "favourites needed
                                // but none cached yet" as a cache MISS so we
                                // fall through to the network (which returns the
                                // real favourites) instead of caching nothing.
                                if (args.query?.favorite === true && favoriteAlbumIds.size === 0) {
                                    return undefined;
                                }
                            }
                            const result = filterAlbumsLocal({
                                favoriteAlbumIds,
                                query: { ...args.query, limit: undefined, startIndex: 0 },
                                rows,
                            });
                            // An artist without a cached album may just not be
                            // synced yet.
                            if (args.query?.artistIds?.length && result?.items.length === 0) {
                                return undefined;
                            }
                            return result?.items;
                        };

                        // A new RANDOM read starts a new shuffle; without this
                        // Auto DJ gets the same "random" albums until a sync.
                        // Later pages slice the shuffle the first page stored.
                        const isNewShuffle =
                            args.query?.sortBy === AlbumListSort.RANDOM && !args.query.startIndex;
                        const sorted = isNewShuffle
                            ? await compute()
                            : await getOrComputeSorted<unknown>('albums', sig, compute);
                        if (isNewShuffle && sorted) storeSorted('albums', sig, sorted);
                        if (sorted === undefined) return undefined;
                        const startIndex = args.query?.startIndex ?? 0;
                        const limit = args.query?.limit;
                        // A negative limit (-1) means "no limit", as in the
                        // controllers (the artist page asks for every album).
                        const items =
                            limit === undefined || limit < 0
                                ? sorted.slice(startIndex)
                                : sorted.slice(startIndex, startIndex + limit);
                        return {
                            items,
                            startIndex,
                            totalRecordCount: sorted.length,
                        } as AlbumListResponse;
                    },
                    queryKey: key,
                    remote: ({ signal }) =>
                        api.controller.getAlbumList({
                            apiClientProps: { serverId: args.serverId, signal },
                            query: args.query,
                        }) as Promise<AlbumListResponse>,
                }),
            queryKey: key,
            ...args.options,
        });
    },
    listCount: (args: QueryHookArgs<ListCountQuery<AlbumListQuery>>) => {
        const key = queryKeys.albums.count(
            args.serverId,
            args.query,
            args.query?.artistIds?.length === 1 ? args.query?.artistIds[0] : undefined,
        );
        // An unfiltered album count equals the exact, sweep-maintained store
        // count, so seed it synchronously and skip the cold COUNT suspend
        // (perf fix #3). Filtered counts seed from the snapshot only.
        const isUnfilteredAlbumCount = isFullyUnfilteredCountQuery(args.query);
        return queryOptions({
            gcTime: 1000 * 60 * 60,
            initialData: (() =>
                isUnfilteredAlbumCount
                    ? readEntityCountFallback(key, 'albums')
                    : readSnapshot(key)) as never,
            initialDataUpdatedAt: 0,
            queryFn: (ctx) =>
                cachedSwr<number>({
                    ctx,
                    fromCache: (db) => readAlbumCountFromCache(db, args.query),
                    queryKey: key,
                    remote: async ({ signal }) => {
                        const optimizedCount = await getOptimizedListCount<
                            ListCountQuery<AlbumListQuery>,
                            AlbumListQuery,
                            { totalRecordCount: null | number }
                        >({
                            client: ctx.client,
                            listQueryFn: controller.getAlbumList,
                            listQueryKeyFn: (serverId, query) =>
                                queryKeys.albums.list(serverId, query),
                            query: args.query,
                            serverId: args.serverId,
                            signal,
                        });

                        if (optimizedCount !== null) return optimizedCount;

                        return api.controller.getAlbumListCount({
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
};
