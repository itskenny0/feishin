import type { InfiniteData } from '@tanstack/react-query';

import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';

import { api } from '/@/renderer/api';
import { queryKeys } from '/@/renderer/api/query-keys';
import {
    readSnapshot,
    searchAlbumsLocal,
    searchArtistsLocal,
    searchSongsLocal,
    writeSnapshot,
} from '/@/renderer/cache';
import { getNavigatorOnline } from '/@/renderer/lib/network-status';
import { QueryHookArgs } from '/@/renderer/lib/react-query';
import { SearchQuery, SearchResponse } from '/@/shared/types/domain-types';

const SEARCH_PAGE_SIZE = 4;
// The app-wide default in lib/react-query.ts.
const SEARCH_STALE_TIME = 1000 * 60 * 5;

interface InfiniteSearchArgs {
    enabled?: boolean;
    searchTerm: string;
    serverId: string | undefined;
}

type SearchEntity = 'albumArtists' | 'albums' | 'songs';

type SearchItem = SearchResponse[SearchEntity][number];

// `hasMore` says whether the server may hold further pages. Pages built only
// from the local index never do, so a follow-up fetch cannot cancel the page 0
// request that is still waiting for the server. `unanswered` marks a page 0 the
// server did not answer for.
type SearchPage = SearchResponse & { hasMore?: boolean; unanswered?: boolean };

// One-in-ten sampling so a debounced search bar that fires three queryFns
// per keystroke doesn't flood devtools. Counter is module-scoped so every
// section shares the same sampling window.
let searchUiLogCounter = 0;
const logSearchUiHitSampled = (
    entity: SearchEntity,
    info: { localCount: number; ms: number; q: string },
): void => {
    searchUiLogCounter += 1;
    if (searchUiLogCounter % 10 === 1) {
        console.info(`[cache] search-ui: local hit (${entity})`, info);
    }
};

const pageRequest = (entity: SearchEntity, startIndex: number) => ({
    albumArtistLimit: entity === 'albumArtists' ? SEARCH_PAGE_SIZE : 0,
    albumArtistStartIndex: entity === 'albumArtists' ? startIndex : 0,
    albumLimit: entity === 'albums' ? SEARCH_PAGE_SIZE : 0,
    albumStartIndex: entity === 'albums' ? startIndex : 0,
    songLimit: entity === 'songs' ? SEARCH_PAGE_SIZE : 0,
    songStartIndex: entity === 'songs' ? startIndex : 0,
});

/**
 * Local-first paged search: page 0 shows the local index hits as soon as they
 * resolve, and the server page then updates those rows in place and appends
 * what only the server knows about, so nothing on screen is taken away.
 */
const searchInfiniteOptions = (
    entity: SearchEntity,
    searchLocal: (query: string, limit: number) => Promise<SearchItem[]>,
    { enabled = true, searchTerm, serverId }: InfiniteSearchArgs,
) => {
    const queryKey = queryKeys.search.infiniteList(serverId ?? '', entity, searchTerm);
    const toPage = (items: SearchItem[], hasMore: boolean): SearchPage =>
        Object.assign({ albumArtists: [], albums: [], hasMore, songs: [] }, { [entity]: items });

    return infiniteQueryOptions({
        enabled: Boolean(serverId && searchTerm && enabled),
        getNextPageParam: (lastPage: SearchPage, allPages: SearchPage[]) =>
            lastPage.hasMore ? allPages.length * SEARCH_PAGE_SIZE : undefined,
        initialPageParam: 0,
        // The default 'online' mode would pause the query offline, and the
        // local index would never be asked.
        networkMode: 'always',
        placeholderData: (previous, previousQuery) => {
            const snapshot = readSnapshot<InfiniteData<SearchPage, number>>(queryKey);
            if (snapshot) return snapshot;
            // While a refined term is in flight keep the previous term's rows.
            if (!searchTerm || previousQuery?.queryKey[0] !== serverId) return undefined;
            return previous?.pages.some((page) => page[entity].length > 0) ? previous : undefined;
        },
        queryFn: async ({ client, pageParam, signal }) => {
            if (!serverId) throw new Error('serverId required');
            const startIndex = pageParam;
            const t0 = performance.now();

            let localHits: SearchItem[] = [];
            let settled = false;
            const localPromise =
                startIndex === 0 && searchTerm.trim()
                    ? searchLocal(searchTerm, SEARCH_PAGE_SIZE).then((hits) => {
                          localHits = hits.slice(0, SEARCH_PAGE_SIZE);
                          logSearchUiHitSampled(entity, {
                              localCount: localHits.length,
                              ms: Math.round(performance.now() - t0),
                              q: searchTerm,
                          });
                          // Paint the local hits while the request is still out,
                          // unless this term already has results on screen.
                          if (
                              !settled &&
                              !signal.aborted &&
                              localHits.length > 0 &&
                              client.getQueryData(queryKey) === undefined &&
                              !readSnapshot(queryKey)
                          ) {
                              client.setQueryData(queryKey, {
                                  pageParams: [0],
                                  pages: [{ ...toPage(localHits, false), unanswered: true }],
                              });
                          }
                      })
                    : Promise.resolve();
            // The network path does not wait for the index; a broken index
            // must not turn into an unhandled rejection.
            const localDone = localPromise.catch(() => undefined);

            const readPages = () => client.getQueryData<InfiniteData<SearchPage, number>>(queryKey);
            // A refetch that cannot reach the server must not swap the rows on
            // screen for the smaller local set.
            const localPage = async () => {
                await localDone;
                const current =
                    readPages() ?? readSnapshot<InfiniteData<SearchPage, number>>(queryKey);
                return { ...(current?.pages[0] ?? toPage(localHits, false)), unanswered: true };
            };

            // A request made offline can hang for a long time in a WebView.
            if (startIndex === 0 && !getNavigatorOnline()) return localPage();

            let response: SearchResponse;
            try {
                response = await api.controller.search({
                    apiClientProps: { serverId, signal },
                    query: { ...pageRequest(entity, startIndex), query: searchTerm },
                });
            } catch (err) {
                // Pages beyond the first have no local equivalent.
                if (startIndex !== 0) throw err;
                return localPage();
            } finally {
                settled = true;
            }

            const serverItems: SearchItem[] = response[entity];
            // The server found nothing: the fuzzy local index may still have hits.
            if (startIndex === 0 && serverItems.length === 0) await localDone;

            // Only the pages before this one: during a refetch the cache still
            // holds the old copy of this page.
            const shown: SearchItem[] =
                startIndex === 0
                    ? localHits
                    : (readPages()
                          ?.pages.slice(0, startIndex / SEARCH_PAGE_SIZE)
                          .flatMap((page): SearchItem[] => page[entity]) ?? []);
            const shownIds = new Set(shown.map((item) => item.id));
            const added = serverItems.filter((item) => !shownIds.has(item.id));
            const serverById = new Map(serverItems.map((item) => [item.id, item]));
            const page = toPage(
                startIndex === 0
                    ? [...localHits.map((item) => serverById.get(item.id) ?? item), ...added]
                    : added,
                serverItems.length >= SEARCH_PAGE_SIZE,
            );

            // A remount on the same term paints these before any lookup.
            const kept =
                startIndex === 0
                    ? undefined
                    : readSnapshot<InfiniteData<SearchPage, number>>(queryKey);
            writeSnapshot(queryKey, {
                pageParams: [...(kept?.pageParams ?? []), startIndex],
                pages: [...(kept?.pages ?? []), page],
            });

            return page;
        },
        queryKey,
        // Stale at once, so coming back to the term or reconnecting asks the
        // server again. This includes a request cancelled by leaving the term,
        // which leaves the early local paint behind as the result.
        staleTime: (query) => (query.state.data?.pages[0]?.unanswered ? 0 : SEARCH_STALE_TIME),
    });
};

export const searchQueries = {
    search: (args: QueryHookArgs<SearchQuery>) => {
        return queryOptions({
            queryFn: ({ signal }) => {
                return api.controller.search({
                    apiClientProps: { serverId: args.serverId, signal },
                    query: args.query,
                });
            },
            queryKey: queryKeys.search.list(args.serverId, args.query),
            ...args.options,
        });
    },
    searchAlbumArtistsInfinite: (args: InfiniteSearchArgs) =>
        searchInfiniteOptions('albumArtists', searchArtistsLocal, args),
    searchAlbumsInfinite: (args: InfiniteSearchArgs) =>
        searchInfiniteOptions('albums', searchAlbumsLocal, args),
    searchSongsInfinite: (args: InfiniteSearchArgs) =>
        searchInfiniteOptions('songs', searchSongsLocal, args),
};
