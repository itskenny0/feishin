// The queue worker against connectivity changes. The DB is the real
// LibraryCacheDb on fake-indexeddb; only the server calls are mocked.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    createFavorite: vi.fn(),
    db: undefined as unknown,
    deleteFavorite: vi.fn(),
    scrobble: vi.fn(),
    toastError: vi.fn(),
}));

vi.mock('/@/renderer/api/controller', () => ({
    controller: {
        createFavorite: mocks.createFavorite,
        deleteFavorite: mocks.deleteFavorite,
        scrobble: mocks.scrobble,
    },
}));
vi.mock('/@/renderer/cache/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('/@/renderer/cache/db')>()),
    getActiveCacheDb: () => mocks.db,
    getActiveCacheDbFor: () => mocks.db,
}));
vi.mock('/@/shared/components/toast/toast', () => ({ toast: { error: mocks.toastError } }));

import { LibraryCacheDb } from '/@/renderer/cache/db';
import { enqueueMutation, startWorker } from '/@/renderer/cache/mutations';
import { eventEmitter } from '/@/renderer/events/event-emitter';
import {
    markServerReachable,
    markServerUnreachable,
    registerReachabilityProbe,
} from '/@/renderer/lib/network-status';
import { LibraryItem } from '/@/shared/types/domain-types';

let db: LibraryCacheDb;
let dbSeq = 0;

const apiClientProps = { serverId: 'server-1' };
const play = (id: string) =>
    enqueueMutation('incrementPlayCount', { apiClientProps, query: { id, submission: true } });
const favorite = (id: string) =>
    enqueueMutation('createFavorite', {
        apiClientProps,
        query: { id: [id], type: LibraryItem.SONG },
    });

// What the API clients do when the server can't be reached.
const networkError = async () => {
    markServerUnreachable();
    throw new Error('Network error');
};

const statuses = async () => (await db.mutationQueue.toArray()).map((row) => row.status);
const settled = (calls: ReturnType<typeof vi.fn>, count: number) =>
    vi.waitFor(async () => {
        expect(calls).toHaveBeenCalledTimes(count);
        expect(await statuses()).not.toContain('in_progress');
    });

beforeEach(async () => {
    vi.clearAllMocks();
    dbSeq += 1;
    db = new LibraryCacheDb(`mutations-worker-${dbSeq}`);
    await db.open();
    mocks.db = db;
    registerReachabilityProbe(async () => false);
    markServerReachable();
});

afterEach(async () => {
    mocks.db = undefined;
    await db.delete();
});

describe('mutation worker connectivity', () => {
    it('keeps an offline play through more than 8 failed deliveries and sends it once back online', async () => {
        mocks.scrobble.mockImplementation(networkError);
        await play('song-1');
        await settled(mocks.scrobble, 1);

        // The link flaps: each reconnect tries again and fails.
        for (let attempt = 2; attempt <= 10; attempt += 1) {
            markServerReachable();
            await settled(mocks.scrobble, attempt);
        }
        expect(await statuses()).toEqual(['pending']);
        expect((await db.favorites.get(['song-1', 'Song']))?.PlayCount).toBe(1);

        mocks.scrobble.mockResolvedValue(null);
        markServerReachable();
        await vi.waitFor(async () => expect(await db.mutationQueue.count()).toBe(0));
        expect(mocks.scrobble).toHaveBeenLastCalledWith(
            expect.objectContaining({ query: { id: 'song-1', submission: true } }),
        );
        expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('sends nothing while offline and delivers in order after the reconnect', async () => {
        markServerUnreachable();
        await play('song-1');
        await play('song-2');
        await startWorker();
        expect(mocks.scrobble).not.toHaveBeenCalled();

        mocks.scrobble.mockResolvedValue(null);
        markServerReachable();
        await vi.waitFor(async () => expect(await db.mutationQueue.count()).toBe(0));
        expect(mocks.scrobble.mock.calls.map(([args]) => args.query.id)).toEqual([
            'song-1',
            'song-2',
        ]);
    });

    it('gives up on a play that keeps timing out on a reachable server', async () => {
        registerReachabilityProbe(async () => true);
        mocks.scrobble.mockImplementation(networkError);
        mocks.createFavorite.mockResolvedValue(null);

        await play('song-1');
        await favorite('song-2');
        await vi.waitFor(async () => {
            // A reconnect ends the wait between two attempts.
            markServerUnreachable();
            markServerReachable();
            expect(await statuses()).toEqual(['failed']);
        });
        expect(mocks.scrobble).toHaveBeenCalledTimes(3);
        expect(mocks.createFavorite).toHaveBeenCalledTimes(1);
        expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('keeps queued changes when the session expired', async () => {
        mocks.createFavorite.mockRejectedValue(Object.assign(new Error('401'), { status: 401 }));
        await favorite('song-1');
        await settled(mocks.createFavorite, 1);
        expect(await statuses()).toEqual(['pending']);
        expect((await db.favorites.get(['song-1', 'Song']))?.IsFavorite).toBe(true);
    });

    it('rolls back a change the server refuses', async () => {
        mocks.createFavorite.mockRejectedValue(Object.assign(new Error('404'), { status: 404 }));
        await favorite('song-1');
        await vi.waitFor(async () => expect(await statuses()).toEqual(['failed']));
        expect(await db.favorites.get(['song-1', 'Song'])).toBeUndefined();
        await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
    });
});

describe('a refused favourite', () => {
    const refuse = () =>
        mocks.createFavorite.mockRejectedValue(Object.assign(new Error('403'), { status: 403 }));
    const row = (ItemId: string, IsFavorite: boolean) =>
        ({ IsFavorite, ItemId, ItemType: 'Song', PlayCount: 0 }) as never;
    const favorites = (id: string[]) => ({
        apiClientProps,
        query: { id, type: LibraryItem.SONG },
    });

    const announced = vi.fn();
    beforeEach(() => eventEmitter.on('USER_FAVORITE', announced));
    afterEach(() => eventEmitter.off('USER_FAVORITE', announced));

    it('announces what each item is restored to', async () => {
        refuse();
        await db.favorites.bulkPut([row('was-favorite', true), row('was-not', false)]);
        await enqueueMutation('createFavorite', favorites(['was-favorite', 'was-not', 'no-row']));
        await vi.waitFor(async () => expect(await statuses()).toEqual(['failed']));

        const event = { itemType: LibraryItem.SONG, serverId: 'server-1' };
        expect(announced.mock.calls.map(([payload]) => payload)).toEqual([
            { ...event, favorite: true, id: ['was-favorite'] },
            { ...event, favorite: false, id: ['was-not', 'no-row'] },
        ]);
    });

    it('leaves an item alone that was changed again meanwhile', async () => {
        markServerUnreachable();
        refuse();
        mocks.deleteFavorite.mockResolvedValue(null);
        await enqueueMutation('createFavorite', favorites(['a', 'b']));
        await enqueueMutation('deleteFavorite', favorites(['a']));
        markServerReachable();
        await vi.waitFor(async () => expect(await statuses()).toEqual(['failed']));

        expect(announced.mock.calls.map(([payload]) => payload.id)).toEqual([['b']]);
    });
});
