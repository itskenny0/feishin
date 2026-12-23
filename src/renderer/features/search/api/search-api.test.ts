import { InfiniteQueryObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    online: true,
    search: vi.fn(),
    searchLocal: vi.fn(),
    snapshots: new Map<string, unknown>(),
}));

vi.mock('/@/renderer/api', () => ({ api: { controller: { search: mocks.search } } }));
vi.mock('/@/renderer/cache', () => ({
    readSnapshot: (key: unknown) => mocks.snapshots.get(JSON.stringify(key)),
    searchAlbumsLocal: mocks.searchLocal,
    searchArtistsLocal: mocks.searchLocal,
    searchSongsLocal: mocks.searchLocal,
    writeSnapshot: (key: unknown, value: unknown) =>
        mocks.snapshots.set(JSON.stringify(key), value),
}));
vi.mock('/@/renderer/lib/network-status', () => ({ getNavigatorOnline: () => mocks.online }));

import { searchQueries } from '/@/renderer/features/search/api/search-api';

const albums = (...ids: string[]) => ids.map((id) => ({ id }));
const response = (...ids: string[]) => ({ albumArtists: [], albums: albums(...ids), songs: [] });

const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
};

const options = (searchTerm: string) =>
    searchQueries.searchAlbumsInfinite({ searchTerm, serverId: 's' });

const observe = (searchTerm: string) => {
    // The app defaults that matter here (lib/react-query.ts).
    const client = new QueryClient({
        defaultOptions: {
            queries: { refetchOnReconnect: true, retry: false, staleTime: 1000 * 60 * 5 },
        },
    });
    // Subscribes the client to onlineManager, for refetch on reconnect.
    client.mount();
    const observer = new InfiniteQueryObserver(client, options(searchTerm));
    const stop = observer.subscribe(() => {});
    const unsubscribe = () => {
        stop();
        client.unmount();
    };
    const ids = () =>
        observer.getCurrentResult().data?.pages.flatMap((p) => p.albums.map((a) => a.id));
    return { ids, observer, unsubscribe };
};

beforeEach(() => {
    mocks.online = true;
    mocks.snapshots.clear();
    mocks.search.mockReset();
    mocks.searchLocal.mockReset();
});

afterEach(() => onlineManager.setOnline(true));

describe('local-first search', () => {
    it('shows local hits before the server answers, then adds the server results', async () => {
        const server = deferred<ReturnType<typeof response>>();
        mocks.search.mockReturnValue(server.promise);
        mocks.searchLocal.mockResolvedValue(albums('l1', 'l2', 'l3', 'l4'));
        const q = observe('storm');

        await vi.waitFor(() => expect(q.ids()).toEqual(['l1', 'l2', 'l3', 'l4']));
        // A next page here would cancel the request that is still out.
        expect(q.observer.getCurrentResult().hasNextPage).toBe(false);

        server.resolve(response('s1', 'l2', 's2', 's3'));
        await vi.waitFor(() => expect(q.ids()).toEqual(['l1', 'l2', 'l3', 'l4', 's1', 's2', 's3']));
        expect(q.observer.getCurrentResult().hasNextPage).toBe(true);

        // A follow-up page must not repeat a row that is already listed.
        mocks.search.mockResolvedValue(response('l4', 's4'));
        await q.observer.fetchNextPage();
        expect(q.ids()).toEqual(['l1', 'l2', 'l3', 'l4', 's1', 's2', 's3', 's4']);
        q.unsubscribe();
    });

    it('keeps the local hits when the server finds nothing', async () => {
        mocks.search.mockResolvedValue(response());
        mocks.searchLocal.mockReturnValue(
            new Promise((resolve) => setTimeout(() => resolve(albums('l1')), 10)),
        );
        const q = observe('strom');

        await vi.waitFor(() => expect(q.ids()).toEqual(['l1']));
        q.unsubscribe();
    });

    it('asks the server again if the term was left before it answered', async () => {
        mocks.search.mockReturnValueOnce(new Promise(() => {}));
        mocks.searchLocal.mockResolvedValue(albums('l1'));
        const q = observe('beat');
        await vi.waitFor(() => expect(q.ids()).toEqual(['l1']));

        mocks.search.mockReturnValue(new Promise(() => {}));
        q.observer.setOptions(options('beatl'));

        mocks.search.mockClear();
        mocks.search.mockResolvedValue(response('s1'));
        q.observer.setOptions(options('beat'));
        await vi.waitFor(() => expect(q.ids()).toEqual(['l1', 's1']));
        expect(mocks.search).toHaveBeenCalledTimes(1);
        q.unsubscribe();
    });

    it('searches the local index while offline without asking the server', async () => {
        mocks.online = false;
        onlineManager.setOnline(false);
        mocks.searchLocal.mockResolvedValue(albums('l1'));
        const q = observe('storm');

        await vi.waitFor(() => expect(q.ids()).toEqual(['l1']));
        expect(mocks.search).not.toHaveBeenCalled();

        mocks.search.mockResolvedValue(response('s1'));
        mocks.online = true;
        onlineManager.setOnline(true);
        await vi.waitFor(() => expect(q.ids()).toEqual(['l1', 's1']));
        q.unsubscribe();
    });

    it('keeps every page on refetch, and the server rows if the refetch is offline', async () => {
        const server: Record<number, string[]> = { 0: ['a', 'b', 'c', 'd'], 4: ['e'] };
        mocks.search.mockImplementation(async ({ query }) =>
            response(...server[query.albumStartIndex]),
        );
        mocks.searchLocal.mockResolvedValue(albums('a'));
        const q = observe('refetch');
        await vi.waitFor(() => expect(q.ids()).toEqual(['a', 'b', 'c', 'd']));
        await q.observer.fetchNextPage();

        await q.observer.refetch();
        expect(q.ids()).toEqual(['a', 'b', 'c', 'd', 'e']);

        mocks.online = false;
        mocks.search.mockRejectedValue(new Error('offline'));
        await q.observer.refetch();
        expect(q.ids()).toEqual(['a', 'b', 'c', 'd', 'e']);
        q.unsubscribe();
    });

    it('keeps the previous rows while a refined term is in flight', async () => {
        mocks.search.mockResolvedValueOnce(response('a'));
        mocks.searchLocal.mockResolvedValue([]);
        const q = observe('beat');
        await vi.waitFor(() => expect(q.ids()).toEqual(['a']));

        mocks.search.mockReturnValue(new Promise(() => {}));
        q.observer.setOptions(options('beatl'));
        expect(q.observer.getCurrentResult().isLoading).toBe(false);
        expect(q.ids()).toEqual(['a']);

        q.observer.setOptions(options(''));
        expect(q.ids()).toBeUndefined();
        q.unsubscribe();
    });

    it('shows the loading state when the previous term had no rows', async () => {
        mocks.search.mockResolvedValueOnce(response());
        mocks.searchLocal.mockResolvedValue([]);
        const q = observe('zzz');
        await vi.waitFor(() => expect(q.ids()).toEqual([]));

        mocks.search.mockReturnValue(new Promise(() => {}));
        q.observer.setOptions(options('zzza'));
        expect(q.observer.getCurrentResult().isLoading).toBe(true);
        q.unsubscribe();
    });
});
