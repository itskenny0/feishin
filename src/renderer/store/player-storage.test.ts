// The queue must survive anything the app does while it is being saved: overlapping updates, a
// failed write, and the app being closed while a write is running.
import type { QueueData, QueueSong } from '/@/shared/types/domain-types';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const NAME = 'player-store';
const QUEUE_KEY = 'player-store-queue';

// Storage with IndexedDB semantics: transactions commit completely or not at all, in the order
// they were created. While `isHeld`, none of them commits (the app dies before they do).
const idb = vi.hoisted(() => {
    const state = {
        data: new Map<string, string>(),
        failNext: false,
        isHeld: false,
        writes: [] as string[][],
    };
    const commit = async (keys: string[], apply: () => void) => {
        state.writes.push(keys);
        const isFailing = state.failNext;
        state.failNext = false;
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (state.isHeld) await new Promise(() => {});
        if (isFailing) throw new Error('quota');
        apply();
    };
    return { commit, state };
});

vi.mock('idb-keyval', () => {
    const { commit, state } = idb;
    const delMany = (keys: string[]) =>
        commit(keys, () => keys.forEach((k) => state.data.delete(k)));
    const setMany = (entries: [string, string][]) =>
        commit(
            entries.map(([key]) => key),
            () => entries.forEach(([key, value]) => state.data.set(key, value)),
        );
    return {
        createStore: () => undefined,
        del: (key: string) => delMany([key]),
        delMany,
        get: async (key: string) => state.data.get(key),
        getMany: async (keys: string[]) => keys.map((key) => state.data.get(key)),
        set: (key: string, value: string) => setMany([[key, value]]),
        setMany,
    };
});

const queueOf = (ids: string[], playCount = 0): QueueData => ({
    default: ids,
    priority: [],
    shuffled: [],
    songs: Object.fromEntries(
        ids.map((id) => [id, { _uniqueId: id, id, name: id, playCount } as unknown as QueueSong]),
    ),
});
const withSongs = (queue: QueueData, playCount: number): QueueData => ({
    ...queue,
    songs: queueOf(queue.default, playCount).songs,
});

const stored = () => ({
    index: JSON.parse(idb.state.data.get(NAME) ?? '{}').state?.player.index,
    queue: JSON.parse(idb.state.data.get(QUEUE_KEY) ?? 'null') as null | QueueData,
});
const seedStored = (index: number, queue: QueueData) => {
    idb.state.data.set(NAME, JSON.stringify({ state: { player: { index } }, version: 4 }));
    idb.state.data.set(QUEUE_KEY, JSON.stringify(queue));
};
const queueWrites = () => idb.state.writes.filter((keys) => keys.includes(QUEUE_KEY)).length;

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

const loadStorage = async () => {
    vi.resetModules();
    return (await import('./utils')).playerStoreStorage;
};
const loadAndRead = async () => {
    const storage = await loadStorage();
    await storage.getItem(NAME);
    const save = (index: number, queue?: QueueData) =>
        storage.setItem(NAME, { state: { player: { index }, queue }, version: 4 });
    return { save, storage };
};
const setVisibility = (value: 'hidden' | 'visible') => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(value);
    document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
    vi.restoreAllMocks();
    idb.state.data.clear();
    idb.state.writes = [];
    idb.state.failNext = false;
    idb.state.isHeld = false;
});

describe('playerStoreStorage', () => {
    it('writes a queue once for a burst of updates and keeps the last state', async () => {
        const { save } = await loadAndRead();
        const queue = queueOf(['a', 'b', 'c']);

        void save(0, queue);
        void save(1, queue);
        await save(2, queue);

        expect(stored()).toMatchObject({ index: 2, queue: { default: ['a', 'b', 'c'] } });
        expect(queueWrites()).toBe(1);
    });

    it('ends with the newest queue when updates arrive while a write is running', async () => {
        const { save } = await loadAndRead();

        void save(0, queueOf(['a']));
        await new Promise((resolve) => setTimeout(resolve, 2));
        void save(0, queueOf(['a', 'b']));
        void save(2, queueOf(['c', 'a', 'b']));
        await settle();

        expect(stored()).toMatchObject({ index: 2, queue: { default: ['c', 'a', 'b'] } });
        // The queue in between was never written
        expect(queueWrites()).toBe(2);
    });

    it('keeps the previous index and queue together when the app dies during a write', async () => {
        seedStored(1, queueOf(['a', 'b']));
        const { save } = await loadAndRead();

        idb.state.isHeld = true;
        void save(3, queueOf(['w', 'x', 'y', 'z']));
        await settle();

        expect(stored()).toMatchObject({ index: 1, queue: { default: ['a', 'b'] } });
    });

    it('writes everything that is waiting when the page closes', async () => {
        const { save } = await loadAndRead();

        void save(0, queueOf(['a', 'b']));
        window.dispatchEvent(new Event('pagehide'));

        // Started in the pagehide handler itself, not in a later task
        expect(queueWrites()).toBe(1);
        await settle();
        expect(stored()).toMatchObject({ index: 0, queue: { default: ['a', 'b'] } });
        expect(queueWrites()).toBe(1);
    });

    it('delays queue writes that only change song metadata until the app is hidden', async () => {
        const { save } = await loadAndRead();
        const queue = queueOf(['a', 'b']);
        await save(0, queue);

        const played = withSongs(queue, 7);
        await save(0, played);
        await save(1, played);
        expect(queueWrites()).toBe(1);
        expect(stored().index).toBe(1);

        setVisibility('hidden');
        await settle();
        expect(queueWrites()).toBe(2);
        expect(stored().queue?.songs.a.playCount).toBe(7);

        // Hidden: nothing may wait, the app can be killed without another event
        void save(1, withSongs(queue, 8));
        await settle();
        expect(stored().queue?.songs.a.playCount).toBe(8);
    });

    it('includes delayed metadata in the next queue change', async () => {
        const { save } = await loadAndRead();
        const queue = queueOf(['a', 'b']);
        await save(0, queue);
        const played = withSongs(queue, 7);
        await save(0, played);

        await save(0, { ...played, default: ['b', 'a'] });

        expect(stored().queue).toMatchObject({
            default: ['b', 'a'],
            songs: { a: { playCount: 7 } },
        });
    });

    it('writes the queue again after a failed write', async () => {
        const { save } = await loadAndRead();
        const queue = queueOf(['a', 'b']);

        idb.state.failNext = true;
        await save(0, queue);
        expect(stored().queue).toBeNull();

        await save(1, queue);
        expect(stored()).toMatchObject({ index: 1, queue: { default: ['a', 'b'] } });
    });

    it('ignores updates from before the stored state was read', async () => {
        seedStored(1, queueOf(['a', 'b']));
        const storage = await loadStorage();

        void storage.setItem(NAME, {
            state: { player: { index: -1 }, queue: queueOf([]) },
            version: 4,
        });
        await settle();

        expect(stored()).toMatchObject({ index: 1, queue: { default: ['a', 'b'] } });
    });

    it('removes the stored queue when queue restore is switched off', async () => {
        seedStored(1, queueOf(['a', 'b']));
        const { save } = await loadAndRead();

        await save(1, undefined);

        expect(stored().queue).toBeNull();
    });
});

describe('player store rehydration', { timeout: 20_000 }, () => {
    const loadPlayerStore = async () => {
        vi.resetModules();
        const { usePlayerStoreBase } = await import('./player.store');
        const { useSettingsStore } = await import('./settings.store');
        await vi.waitFor(() => expect(usePlayerStoreBase.getState().hydrated).toBe(true));
        await settle();
        return { usePlayerStoreBase, useSettingsStore };
    };

    it('restores the queue without writing it back', async () => {
        const { priority: _, ...legacyQueue } = queueOf(['a', 'b']);
        seedStored(1, legacyQueue as QueueData);

        const { usePlayerStoreBase } = await loadPlayerStore();

        expect(usePlayerStoreBase.getState().getCurrentSong()?.id).toBe('b');
        expect(usePlayerStoreBase.getState().queue.priority).toEqual([]);
        expect(queueWrites()).toBe(0);

        // It is still recognized as changed afterwards
        usePlayerStoreBase.getState().moveSelectedToTop([queueOf(['b']).songs.b]);
        await settle();
        expect(stored()).toMatchObject({ index: 0, queue: { default: ['b', 'a'] } });
    });

    it('saves a favorite right away and a play count later', async () => {
        seedStored(1, queueOf(['a', 'b']));
        await loadPlayerStore();
        const { incrementQueuePlayCount, updateQueueFavorites } = await import('./player.store');

        incrementQueuePlayCount(['a']);
        await settle();
        expect(queueWrites()).toBe(0);

        updateQueueFavorites(['b'], true);
        await settle();
        expect(queueWrites()).toBe(1);
        expect(stored().queue?.songs).toMatchObject({
            a: { playCount: 1 },
            b: { userFavorite: true },
        });
    });

    it('has no current song when an empty queue was stored with a position', async () => {
        seedStored(0, queueOf([]));

        const { usePlayerStoreBase } = await loadPlayerStore();

        expect(usePlayerStoreBase.getState().player.index).toBe(-1);
    });

    it('starts with an empty queue when none is stored', async () => {
        idb.state.data.set(
            NAME,
            JSON.stringify({
                state: { player: { pauseOnNextSongEnd: true, volume: 40 } },
                version: 4,
            }),
        );

        const { usePlayerStoreBase } = await loadPlayerStore();

        const { player, queue } = usePlayerStoreBase.getState();
        expect(queue.default).toEqual([]);
        expect(player.volume).toBe(40);
        expect(player.index).toBe(-1);
        expect(player.pauseOnNextSongEnd).toBe(false);
    });

    it.each([
        ['dlna', 80, 'local'],
        // Left behind by a cast that ended normally: the current volume and engine win
        ['web', 30, 'web'],
    ])('recovers from a cast that was active at exit (%s)', async (type, volume, restoredType) => {
        idb.state.data.set(NAME, JSON.stringify({ state: { player: { volume: 30 } }, version: 4 }));
        localStorage.setItem(
            'store_settings',
            JSON.stringify({
                state: {
                    playback: { previousLocalVolume: 80, previousPlayerType: 'local', type },
                },
                version: 82,
            }),
        );

        const { usePlayerStoreBase, useSettingsStore } = await loadPlayerStore();
        localStorage.clear();

        expect(usePlayerStoreBase.getState().player.volume).toBe(volume);
        const { playback } = useSettingsStore.getState();
        expect(playback.type).toBe(restoredType);
        expect(playback.previousLocalVolume).toBeUndefined();
        expect(playback.previousPlayerType).toBeUndefined();
    });
});
