import type { QueueData, QueueSong } from '/@/shared/types/domain-types';
import type { PersistStorage } from 'zustand/middleware';

import { createStore, del, delMany, get, getMany, set, setMany, type UseStore } from 'idb-keyval';
import mergeWith from 'lodash/mergeWith';

import { logger } from '/@/renderer/utils/logger';

type PlayerStorePersistedSlice = {
    player?: unknown;
    queue?: QueueData;
};

type PlayerStoreWrite = { name: string; state: PlayerStorePersistedSlice; version?: number };

export function cleanQueueForPersistence(queue: QueueData): QueueData {
    const allQueueIds = new Set(queue.default || []);
    const songs = queue.songs || {};
    const cleanedSongs: Record<string, QueueSong> = {};

    for (const [id, song] of Object.entries(songs)) {
        if (allQueueIds.has(id)) {
            cleanedSongs[id] = song;
        }
    }

    return {
        ...queue,
        songs: cleanedSongs,
    };
}

// Migrate from v3 to v4 to handle queue migration
export async function migratePlayerStorePersist(storeName: string): Promise<void> {
    const mainRaw = await get(storeName);
    if (!mainRaw) {
        return;
    }

    let parsed: { state?: { player?: unknown; queue?: QueueData }; version?: number };
    try {
        parsed = JSON.parse(mainRaw as string);
    } catch {
        return;
    }

    const embeddedQueue = parsed.state?.queue;
    if (embeddedQueue === undefined) {
        return;
    }

    const queueKey = `${storeName}-queue`;
    const queueSeparateRaw = await get(queueKey);

    if (!queueSeparateRaw) {
        const cleaned = cleanQueueForPersistence(embeddedQueue);
        await set(queueKey, JSON.stringify(cleaned));
    }

    await set(
        storeName,
        JSON.stringify({
            state: { player: parsed.state?.player },
            version: parsed.version,
        }),
    );
}

function playerStoreQueueKey(storeName: string): string {
    return `${storeName}-queue`;
}

// How long a change of song metadata only (a play count) may wait for its queue write. The queue
// also reaches storage before that: with the next change of its order, when the app is hidden, or
// when `flushPlayerStore` is called.
const QUEUE_METADATA_WRITE_DELAY = 5 * 60 * 1000;

// The queue that is in storage, or that the running write puts there.
let storedQueue: QueueData | undefined;
// The newest state that was not written yet. Older ones are dropped, never written afterwards.
let pendingWrite: PlayerStoreWrite | undefined;
let runningWrites: Promise<void> | undefined;
// Set while storage has the right queue order but outdated song metadata.
let metadataWrite: undefined | { timer: ReturnType<typeof setTimeout>; write: PlayerStoreWrite };
// Writes from before the stored state was read would replace the stored queue with an empty one.
let isLoaded = false;

const isSameQueueOrder = (a: QueueData, b: QueueData) =>
    a.default === b.default && a.priority === b.priority && a.shuffled === b.shuffled;

// idb-keyval's default database. Committing explicitly lets a write that was started while the page
// closes still complete; without it the browser aborts the transaction.
const defaultStore = createStore('keyval-store', 'keyval');
const committingStore: UseStore = (mode, callback) =>
    defaultStore(mode, (store) => {
        const result = callback(store);
        store.transaction.commit?.();
        return result;
    });

function dropMetadataWrite(): void {
    clearTimeout(metadataWrite?.timer);
    metadataWrite = undefined;
}

// The player record and the queue go into one transaction: `player.index` points into the queue,
// so a stored index must never be paired with another queue when the app is killed.
async function writePlayerStore(write: PlayerStoreWrite, includeMetadata: boolean): Promise<void> {
    const { name, state, version } = write;
    const { player, queue } = state;
    const playerEntry: [string, string] = [name, JSON.stringify({ state: { player }, version })];

    if (queue === undefined) {
        dropMetadataWrite();
        storedQueue = undefined;
        await Promise.all([
            set(...playerEntry, committingStore),
            del(playerStoreQueueKey(name), committingStore),
        ]);
        return;
    }

    if (queue === storedQueue) {
        dropMetadataWrite();
        await set(...playerEntry, committingStore);
        return;
    }

    if (!includeMetadata && storedQueue && isSameQueueOrder(queue, storedQueue)) {
        const timer =
            metadataWrite?.timer ?? setTimeout(flushPlayerStore, QUEUE_METADATA_WRITE_DELAY);
        metadataWrite = { timer, write };
        await set(...playerEntry, committingStore);
        return;
    }

    dropMetadataWrite();
    storedQueue = queue;
    try {
        await setMany(
            [
                playerEntry,
                [playerStoreQueueKey(name), JSON.stringify(cleanQueueForPersistence(queue))],
            ],
            committingStore,
        );
    } catch (error) {
        // Not stored after all: the next change writes the queue again
        if (storedQueue === queue) storedQueue = undefined;
        throw error;
    }
}

const logWriteError = (error: unknown) =>
    logger.error('Failed to persist the player store', { error: String(error) });

// Writes everything that is still waiting. Not deferred: the page may be about to close.
export function flushPlayerStore(): void {
    const write = pendingWrite ?? metadataWrite?.write;
    if (!write) return;
    pendingWrite = undefined;
    writePlayerStore(write, true).catch(logWriteError);
}

async function runPendingWrites(): Promise<void> {
    // Serializing a long queue takes a while: let the event handler that changed it finish first.
    // Further updates from the same handler end up in the same write.
    await new Promise((resolve) => setTimeout(resolve));

    while (pendingWrite) {
        const write = pendingWrite;
        pendingWrite = undefined;
        await writePlayerStore(write, false).catch(logWriteError);
    }

    runningWrites = undefined;
}

const flushWhenHidden = () => {
    if (document.visibilityState === 'hidden') flushPlayerStore();
};

export const playerStoreStorage: PersistStorage<unknown> = {
    getItem: async (name) => {
        document.addEventListener('visibilitychange', flushWhenHidden);
        window.addEventListener('pagehide', flushPlayerStore);
        const [mainRaw, queueRaw] = await getMany([name, playerStoreQueueKey(name)]);
        isLoaded = true;
        if (!mainRaw) {
            return null;
        }

        let parsed: { state?: { player?: unknown; queue?: QueueData }; version?: number };
        try {
            parsed = JSON.parse(mainRaw as string);
        } catch (error) {
            logger.warn('Failed to parse player store', { error: String(error) });
            return null;
        }

        const version = parsed.version;
        let queue: QueueData | undefined;

        if (queueRaw) {
            try {
                queue = JSON.parse(queueRaw as string) as QueueData;
                storedQueue = queue;
            } catch (error) {
                logger.warn('Failed to parse player queue', { error: String(error) });
                queue = undefined;
            }
        } else if (parsed.state?.queue) {
            // Fallback to legacy format if queue is not found
            queue = parsed.state.queue;
        }

        return {
            state: {
                player: parsed.state?.player,
                queue,
            } satisfies PlayerStorePersistedSlice,
            version,
        };
    },

    removeItem: async (name) => {
        pendingWrite = undefined;
        dropMetadataWrite();
        storedQueue = undefined;
        await delMany([name, playerStoreQueueKey(name)]);
    },

    setItem: (name, value) => {
        if (!isLoaded) return;

        const state = value.state as PlayerStorePersistedSlice;
        pendingWrite = { name, state, version: value.version };

        // A hidden app can be killed at any time, and its timers are throttled
        if (document.visibilityState === 'hidden') {
            flushPlayerStore();
            return;
        }

        runningWrites ??= runPendingWrites();
        return runningWrites;
    },
};

// Lists and records the user can shorten in the settings
const REPLACED_KEYS = new Set(['columns', 'presets', 'sources', 'tagConfigs']);

/**
 * A custom deep merger that replaces the values under `REPLACED_KEYS` with the persistent
 * state, instead of the default merge behavior. This is important to preserve the user's
 * order, and not lead to an inconsistent state (e.g. multiple 'Favorite' keys) or bring back
 * entries the user removed. Other arrays are merged by index, so new default entries are appended.
 * @param persistedState the persistent state
 * @param currentState the current state
 * @returns the a custom deep merge
 */
export const mergeOverridingColumns = <T>(persistedState: unknown, currentState: T) => {
    return mergeWith(currentState, persistedState, (_original, persistent, key) => {
        if (REPLACED_KEYS.has(key)) {
            return persistent;
        }

        return undefined;
    });
};
