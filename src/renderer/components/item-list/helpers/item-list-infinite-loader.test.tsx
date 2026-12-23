// Regression test: the infinite-loader's item accessors must rotate their
// function identity whenever `dataVersion` advances.
//
// Why this matters (playlists table froze as skeletons, device 2026-06-10):
// the backing item map is mutated IN PLACE, so `getItem` is an impure read.
// This app is built with the React Compiler, which auto-memoizes the
// `item = getRowItem(rowIndex)` derivation inside every cell keyed on the
// accessor's identity. An identity-STABLE accessor is invisible to the
// compiler's dependency tracking: a cell that mounted before its page landed
// re-renders on the version bump (via useSyncExternalStore) yet reuses the
// stale memoized `item` (undefined → frozen skeleton). Tying the accessor
// identity to `dataVersion` makes the freshly-written page a tracked
// dependency so the compiler recomputes `item`.
//
// NOTE: vitest runs source through esbuild, NOT the babel React Compiler, so
// the freeze itself can't be reproduced here. We instead lock down the
// invariant the fix depends on — accessor identity advances with the version.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('/@/renderer/cache', () => ({
    applyListPageToCache: vi.fn(),
    entityForLibraryItem: vi.fn(() => 'playlist'),
    preloadThumbnailUrls: vi.fn(() => Promise.resolve()),
    prepareExplicitRefresh: vi.fn(),
    shouldRevalidateFromNetwork: vi.fn(() => false),
}));

const cacheDb = vi.hoisted(() => ({ active: {} as object | undefined }));
vi.mock('/@/renderer/cache/db', () => ({ getActiveCacheDbFor: () => cacheDb.active }));

import { preloadThumbnailUrls } from '/@/renderer/cache';
import { useItemListInfiniteLoader } from '/@/renderer/components/item-list/helpers/item-list-infinite-loader';
import { ListContext } from '/@/renderer/context/list-context';
import { eventEmitter } from '/@/renderer/events/event-emitter';
import { LibraryItem, SortKeyRandom } from '/@/shared/types/domain-types';

const makeWrapper = () => {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { gcTime: 0, retry: false } },
    });
    return ({ children }: { children: React.ReactNode }) => (
        <QueryClientProvider client={queryClient}>
            <ListContext.Provider value={{ pageKey: 'test' }}>{children}</ListContext.Provider>
        </QueryClientProvider>
    );
};

const renderLoader = () => {
    // A resolved-data count query keeps the suspense boundary out of the way.
    const listCountQuery = {
        queryFn: () => Promise.resolve(3),
        queryKey: ['srv', 'count', LibraryItem.PLAYLIST] as const,
    } as any;

    const listQueryFn = vi.fn(async ({ query }: { query: { startIndex: number } }) => ({
        items: [
            {
                _itemType: LibraryItem.PLAYLIST,
                id: `id-${query.startIndex}`,
                name: `Row ${query.startIndex}`,
            },
        ],
    }));

    return renderHook(
        () =>
            useItemListInfiniteLoader({
                eventKey: 'PLAYLIST',
                itemsPerPage: 1,
                itemType: LibraryItem.PLAYLIST,
                listCountQuery,
                listQueryFn,
                query: { sortBy: 'name' },
                serverId: 'srv',
            }),
        { wrapper: makeWrapper() },
    );
};

describe('useItemListInfiniteLoader accessor identity', () => {
    it('rotates getItem / getItemIndex identity when a page write advances dataVersion', async () => {
        const { result } = renderLoader();

        // Let the suspense-driven initial fetch settle.
        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });

        const v0 = result.current.dataVersion;
        const getItem0 = result.current.getItem;
        const getItemIndex0 = result.current.getItemIndex;

        // Simulate a page landing: drive a range change so the loader writes a
        // page and bumps the version.
        await act(async () => {
            await result.current.onRangeChanged({ startIndex: 2, stopIndex: 2 });
            await new Promise((r) => setTimeout(r, 50));
        });

        expect(result.current.dataVersion).toBeGreaterThan(v0);
        // The load-bearing invariant: a new version => new accessor identities,
        // so the React-Compiler-memoized `item` derivation in every cell
        // invalidates and re-reads the (mutated-in-place) map.
        expect(result.current.getItem).not.toBe(getItem0);
        expect(result.current.getItemIndex).not.toBe(getItemIndex0);
    });
});

describe('useItemListInfiniteLoader visible range', () => {
    it('fetches every unloaded page the visible range spans', async () => {
        const listQueryFn = vi.fn(async ({ query }: { query: { startIndex: number } }) => ({
            items: Array.from({ length: 10 }, (_, i) => ({
                _itemType: LibraryItem.ALBUM,
                id: `span-${query.startIndex + i}`,
            })),
        }));

        const { result } = renderHook(
            () =>
                useItemListInfiniteLoader({
                    eventKey: 'ALBUM',
                    itemsPerPage: 10,
                    itemType: LibraryItem.ALBUM,
                    listCountQuery: {
                        queryFn: () => Promise.resolve(40),
                        queryKey: ['srv', 'count', 'span'],
                    } as any,
                    listQueryFn: listQueryFn as any,
                    query: { searchTerm: 'span' },
                    serverId: 'srv',
                }),
            { wrapper: makeWrapper() },
        );

        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });

        // A jump (scrollbar drag, scroll restore) to rows 15-25: pages 1 and 2
        // are both on screen and neither is loaded.
        await act(async () => {
            await result.current.onRangeChanged({ startIndex: 15, stopIndex: 25 });
            await new Promise((r) => setTimeout(r, 50));
        });

        expect(result.current.getItem(15)).toMatchObject({ id: 'span-15' });
        expect(result.current.getItem(25)).toMatchObject({ id: 'span-25' });
    });
});

describe('useItemListInfiniteLoader query change', () => {
    it('does not write a late page from the previous query into the new query', async () => {
        const items = (term: string, startIndex: number) =>
            Array.from({ length: 10 }, (_, i) => ({
                _itemType: LibraryItem.ALBUM,
                id: `${term}-${startIndex + i}`,
            }));

        let releaseStalePage: () => void = () => {};
        const listQueryFn = vi.fn(
            ({ query }: { query: { searchTerm: string; startIndex: number } }) => {
                const page = { items: items(query.searchTerm, query.startIndex) };
                if (query.searchTerm === 'late-a' && query.startIndex === 10) {
                    return new Promise<typeof page>((resolve) => {
                        releaseStalePage = () => resolve(page);
                    });
                }
                return Promise.resolve(page);
            },
        );

        const { rerender, result } = renderHook(
            ({ searchTerm }: { searchTerm: string }) =>
                useItemListInfiniteLoader({
                    eventKey: 'ALBUM',
                    itemsPerPage: 10,
                    itemType: LibraryItem.ALBUM,
                    listCountQuery: {
                        queryFn: () => Promise.resolve(30),
                        queryKey: ['srv', 'count', searchTerm],
                    } as any,
                    listQueryFn: listQueryFn as any,
                    query: { searchTerm },
                    serverId: 'srv',
                }),
            { initialProps: { searchTerm: 'late-a' }, wrapper: makeWrapper() },
        );

        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });

        // Scroll into page 1 of query A; its fetch stays in flight.
        act(() => {
            void result.current.onRangeChanged({ startIndex: 12, stopIndex: 15 });
        });

        // The query changes (e.g. the search term); B's page 1 lands first.
        rerender({ searchTerm: 'late-b' });
        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });
        expect(result.current.getItem(10)).toMatchObject({ id: 'late-b-10' });

        // A's stale response must not overwrite B's rows.
        await act(async () => {
            releaseStalePage();
            await new Promise((r) => setTimeout(r, 50));
        });
        expect(result.current.getItem(10)).toMatchObject({ id: 'late-b-10' });
    });
});

describe('useItemListInfiniteLoader random refresh', () => {
    it('shows one permutation after a refresh, not a server page among local ones', async () => {
        const rows = (ids: number[]) => ({
            items: ids.map((id) => ({ _itemType: LibraryItem.ALBUM, id: `random-${id}` })),
        });
        const listQueryFn = vi.fn(async () => rows([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]));

        const { result } = renderHook(
            () =>
                useItemListInfiniteLoader({
                    eventKey: 'ALBUM',
                    itemsPerPage: 10,
                    itemType: LibraryItem.ALBUM,
                    listCountQuery: {
                        queryFn: () => Promise.resolve(20),
                        queryKey: ['srv', 'count', 'random'],
                    } as any,
                    listQueryFn: listQueryFn as any,
                    localFetchPage: async ({ startIndex }) =>
                        rows(Array.from({ length: 10 }, (_, i) => startIndex + i)),
                    query: { sortBy: SortKeyRandom },
                    serverId: 'srv',
                }),
            { wrapper: makeWrapper() },
        );
        const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 50)));
        await settle();

        eventEmitter.emit('ITEM_LIST_REFRESH', { key: 'ALBUM' });
        await settle();
        await act(async () => {
            await result.current.onRangeChanged({ startIndex: 0, stopIndex: 19 });
        });
        await settle();

        const ids = Array.from(
            { length: 20 },
            (_, i) => (result.current.getItem(i) as undefined | { id: string })?.id,
        );
        expect(new Set(ids).size).toBe(20);
        expect(ids).not.toContain(undefined);
        expect(listQueryFn).not.toHaveBeenCalled();
    });
});

describe('useItemListInfiniteLoader rows that outlive a fetch or a mount', () => {
    const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 50))));

    const makeArgs = (searchTerm: string, listQueryFn: unknown) => ({
        eventKey: 'SONG',
        itemsPerPage: 10,
        itemType: LibraryItem.SONG,
        listCountQuery: {
            queryFn: () => Promise.resolve(20),
            queryKey: ['srv', 'count', searchTerm],
        } as any,
        listQueryFn: listQueryFn as any,
        query: { searchTerm },
        serverId: 'srv',
        thumbnailVariant: 'table',
    });

    const page = (prefix: string, startIndex: number) => ({
        items: Array.from({ length: 10 }, (_, i) => ({
            _itemType: LibraryItem.SONG,
            albumId: 'album',
            id: `${prefix}-${startIndex + i}`,
            imageId: `track-${startIndex + i}`,
            userFavorite: false,
        })),
    });

    it('preloads song covers under the album key the cells look up', async () => {
        vi.mocked(preloadThumbnailUrls).mockClear();
        const args = makeArgs(
            'covers',
            vi.fn(async () => page('cover', 0)),
        );
        renderHook(() => useItemListInfiniteLoader(args), { wrapper: makeWrapper() });
        await settle();

        expect(preloadThumbnailUrls).toHaveBeenCalledWith(Array(10).fill('album'), 'table');
    });

    it('keeps the rows when a refresh fails, and drops stale pages when it succeeds', async () => {
        let prefix: null | string = 'old';
        const args = makeArgs(
            'refresh',
            vi.fn(async ({ query }: { query: { startIndex: number } }) => {
                if (!prefix) throw new Error('Network Error');
                return page(prefix, query.startIndex);
            }),
        );
        const { result } = renderHook(() => useItemListInfiniteLoader(args), {
            wrapper: makeWrapper(),
        });
        await settle();
        await act(async () => {
            await result.current.onRangeChanged({ startIndex: 0, stopIndex: 15 });
        });
        await settle();
        expect(result.current.getItem(15)).toMatchObject({ id: 'old-15' });

        prefix = null;
        await act(async () => {
            await result.current.refresh(true).catch(() => {});
        });
        expect(result.current.getItem(0)).toMatchObject({ id: 'old-0' });
        expect(result.current.getItem(15)).toMatchObject({ id: 'old-15' });

        prefix = 'new';
        await act(async () => {
            await result.current.refresh(true);
        });
        expect(result.current.getItem(0)).toMatchObject({ id: 'new-0' });
        expect(result.current.getItemIndex('old-0')).toBeUndefined();
        expect(result.current.getLoadedItems()).not.toContainEqual(
            expect.objectContaining({ id: 'old-15' }),
        );
    });

    it('shows a favorite and rating set while the list was unmounted', async () => {
        const listQueryFn = vi.fn(async ({ query }: { query: { startIndex: number } }) =>
            page('fav', query.startIndex),
        );
        const args = makeArgs('favorites', listQueryFn);
        const wrapper = makeWrapper();
        const first = renderHook(() => useItemListInfiniteLoader(args), { wrapper });
        await settle();
        first.unmount();

        const payload = { id: ['fav-3'], itemType: LibraryItem.SONG, serverId: 'srv' };
        eventEmitter.emit('USER_FAVORITE', { ...payload, favorite: true });
        eventEmitter.emit('USER_RATING', { ...payload, rating: 4 });
        eventEmitter.emit('USER_FAVORITE', { ...payload, favorite: false, serverId: 'other' });

        const { result } = renderHook(() => useItemListInfiniteLoader(args), { wrapper });
        await settle();
        expect(result.current.getItem(3)).toMatchObject({ userFavorite: true, userRating: 4 });

        // A mounted list re-renders with the change.
        const { dataVersion } = result.current;
        act(() => eventEmitter.emit('USER_FAVORITE', { ...payload, favorite: false }));
        await settle();
        expect(result.current.dataVersion).toBeGreaterThan(dataVersion);
        expect(result.current.getItem(3)).toMatchObject({ userFavorite: false });
    });

    it('applies a favorite reported by the artist page to the Artists list', async () => {
        const args = {
            ...makeArgs(
                'artists',
                vi.fn(async () => page('artist', 0)),
            ),
            itemType: LibraryItem.ARTIST,
        };
        const { result } = renderHook(() => useItemListInfiniteLoader(args), {
            wrapper: makeWrapper(),
        });
        await settle();

        const { dataVersion } = result.current;
        act(() =>
            eventEmitter.emit('USER_FAVORITE', {
                favorite: true,
                id: ['artist-3'],
                itemType: LibraryItem.ALBUM_ARTIST,
                serverId: 'srv',
            }),
        );
        await settle();
        expect(result.current.dataVersion).toBeGreaterThan(dataVersion);
        expect(result.current.getItem(3)).toMatchObject({ userFavorite: true });
    });
});

describe('useItemListInfiniteLoader play counts', () => {
    it('updates a loaded row in place', async () => {
        const listQueryFn = vi.fn(async () => ({ items: [{ id: 'played', playCount: 0 }] }));

        const { result } = renderHook(
            () =>
                useItemListInfiniteLoader({
                    eventKey: 'SONG',
                    itemsPerPage: 1,
                    itemType: LibraryItem.SONG,
                    listCountQuery: {
                        queryFn: () => Promise.resolve(1),
                        queryKey: ['srv', 'count', 'played'],
                    } as any,
                    listQueryFn,
                    query: { sortBy: 'random' },
                    serverId: 'srv',
                }),
            { wrapper: makeWrapper() },
        );

        await act(async () => {
            await new Promise((r) => setTimeout(r, 50));
        });
        await act(async () => {
            eventEmitter.emit('USER_PLAY_COUNT', {
                playCounts: new Map([['played', 3]]),
                serverId: 'srv',
            });
            await new Promise((r) => setTimeout(r, 50));
        });

        expect(result.current.getItem(0)).toEqual({ id: 'played', playCount: 3 });
        expect(listQueryFn).toHaveBeenCalledTimes(1);
    });
});

describe('useItemListInfiniteLoader around a server switch', () => {
    it('does not fill the list from the database of another server', async () => {
        cacheDb.active = undefined;
        const localFetchPage = vi.fn(async () => ({ items: [{ id: 'other-server' }] }));
        const { result } = renderHook(
            () =>
                useItemListInfiniteLoader({
                    eventKey: 'ALBUM',
                    itemsPerPage: 1,
                    itemType: LibraryItem.ALBUM,
                    listCountQuery: {
                        queryFn: () => Promise.resolve(1),
                        queryKey: ['srv', 'count', 'switch'],
                    } as any,
                    listQueryFn: async () => ({ items: [{ id: 'own' }] }),
                    localFetchPage,
                    query: { searchTerm: 'switch' },
                    serverId: 'srv',
                }),
            { wrapper: makeWrapper() },
        );
        await act(() => new Promise<void>((r) => setTimeout(r, 50)));
        cacheDb.active = {};

        expect(localFetchPage).not.toHaveBeenCalled();
        expect(result.current.getItem(0)).toMatchObject({ id: 'own' });
    });
});

describe('useItemListInfiniteLoader after a prune', () => {
    const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 50))));

    // Page size 3; `a2` is deleted on the server and pruned from the cache.
    const setup = (name: string) => {
        let rows = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'];
        const wrapper = makeWrapper();
        const args = {
            eventKey: 'GENRE_ALBUM',
            itemsPerPage: 3,
            itemType: LibraryItem.ALBUM,
            listCountQuery: {
                queryFn: () => Promise.resolve(rows.length),
                queryKey: ['srv', 'albums', 'count', name],
            } as any,
            listQueryFn: vi.fn(),
            localFetchPage: async ({
                limit,
                startIndex,
            }: {
                limit: number;
                startIndex: number;
            }) => ({
                items: rows.slice(startIndex, startIndex + limit).map((id) => ({ id })),
            }),
            query: { searchTerm: name },
            serverId: 'srv',
        };
        const seen: (string | undefined)[] = [];
        const shown = (result: { current: ReturnType<typeof useItemListInfiniteLoader> }) =>
            Array.from(
                { length: result.current.itemCount },
                (_, i) => result.current.getItem(i)?.id,
            );
        return {
            args,
            mount: () =>
                renderHook(
                    () => {
                        const list = useItemListInfiniteLoader(args);
                        seen.push(...[0, 1, 2].map((i) => list.getItem(i)?.id));
                        return list;
                    },
                    { wrapper },
                ),
            prune: (ids = ['a2']) => {
                rows = rows.filter((id) => !ids.includes(id));
                eventEmitter.emit('LIST_ROWS_PRUNED', {
                    itemTypes: [LibraryItem.ALBUM],
                    serverId: 'srv',
                });
            },
            seen,
            shown,
        };
    };
    const scroll = (
        result: { current: ReturnType<typeof useItemListInfiniteLoader> },
        startIndex: number,
        stopIndex: number,
    ) =>
        act(async () => {
            await result.current.onRangeChanged({ startIndex, stopIndex });
            await new Promise((r) => setTimeout(r, 200));
        });

    it('replaces the rows of an open list in place', async () => {
        const { args, mount, prune, seen, shown } = setup('prune-open');
        const { result } = mount();
        await settle();
        await scroll(result, 0, 2);

        seen.length = 0;
        act(() => prune());
        await settle();
        expect(shown(result).slice(0, 3)).toEqual(['a1', 'a3', 'a4']);
        // Never a skeleton in between.
        expect(seen).not.toContain(undefined);

        await scroll(result, 3, 5);
        expect(shown(result)).toEqual(['a1', 'a3', 'a4', 'a5', 'a6', 'a7']);
        expect(args.listQueryFn).not.toHaveBeenCalled();
    });

    // The prune takes the last page away.
    it.each(['open', 'closed'])('reads no page past the new end (%s list)', async (state) => {
        const { args, mount, prune, shown } = setup(`prune-end-${state}`);
        let { result, unmount } = mount();
        await settle();
        await scroll(result, 0, 2);
        await scroll(result, 3, 6);
        expect(shown(result)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);

        if (state === 'closed') unmount();
        act(() => prune());
        await settle();
        if (state === 'closed') {
            ({ result, unmount } = mount());
            // Restored scroll position, before the new count is in.
            await scroll(result, 4, 6);
        }
        expect(shown(result).slice(3)).toEqual(['a5', 'a6', 'a7']);

        await scroll(result, 3, 5);
        expect(args.listQueryFn).not.toHaveBeenCalled();
    });

    it('keeps every row in view when the list ends before the visible range', async () => {
        const { args, mount, prune, shown } = setup('prune-past-end');
        const { result } = mount();
        await settle();
        await scroll(result, 0, 2);
        await scroll(result, 4, 6);

        act(() => prune(['a2', 'a3', 'a4']));
        await settle();
        expect(shown(result)).toEqual(['a1', 'a5', 'a6', 'a7']);
        expect(args.listQueryFn).not.toHaveBeenCalled();
    });

    it('repairs a list that was closed when it is opened again', async () => {
        const { mount, prune, shown } = setup('prune-closed');
        const first = mount();
        await settle();
        await scroll(first.result, 0, 5);
        first.unmount();
        prune();

        const { result } = mount();
        await settle();
        expect(result.current.getItem(1)?.id).toBe('a2');
        await scroll(result, 0, 2);
        await scroll(result, 3, 5);
        expect(shown(result)).not.toContain('a2');
        expect(shown(result).slice(0, 6)).toEqual(['a1', 'a3', 'a4', 'a5', 'a6', 'a7']);
    });
});
