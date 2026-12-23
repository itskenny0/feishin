import { nanoid } from 'nanoid';
import { useMemo } from 'react';
import { persist, subscribeWithSelector } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import { useShallow } from 'zustand/react/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import { eventEmitter } from '/@/renderer/events/event-emitter';
import { useRadioStore as useRadioPlayerStore } from '/@/renderer/features/radio/hooks/use-radio-player';
import { perfLog } from '/@/renderer/lib/perf-log';
import { createSelectors } from '/@/renderer/lib/zustand';
import { useSettingsStore } from '/@/renderer/store/settings.store';
import {
    setTimestamp as setTimestampStore,
    useTimestampStoreBase,
} from '/@/renderer/store/timestamp.store';
import {
    flushPlayerStore,
    migratePlayerStorePersist,
    playerStoreStorage,
} from '/@/renderer/store/utils';
import { shuffleInPlace } from '/@/renderer/utils/shuffle';
import { PlayerData, QueueData, QueueSong, Song } from '/@/shared/types/domain-types';
import {
    CrossfadeStyle,
    Play,
    PlayerRepeat,
    PlayerShuffle,
    PlayerStatus,
    PlayerStyle,
    PlayerType,
} from '/@/shared/types/types';

export interface PlayerState extends Actions, State {}

interface Actions {
    addToQueueByType: (items: Song[], playType: Play, playSongId?: string) => void;
    addToQueueByUniqueId: (
        items: Song[],
        uniqueId: string,
        edge: 'bottom' | 'top',
        playSongId?: string,
        pinAboveUpNext?: boolean,
        space?: QueueSpace,
    ) => void;
    clearQueue: () => void;
    clearSelected: (items: QueueSong[]) => void;
    decreaseVolume: (value: number) => void;
    getCurrentSong: () => QueueSong | undefined;
    getPlayerData: () => PlayerData;
    getQueue: () => GroupedQueue;
    getQueueOrder: () => GroupedQueue;
    getVisibleQueue: () => GroupedQueue;
    increaseVolume: (value: number) => void;
    mediaAutoNext: () => PlayerData;
    mediaNext: (toNextAlbum: boolean) => void;
    mediaPause: () => void;
    mediaPlay: (id?: string) => void;
    mediaPlayByIndex: (index: number) => void;
    mediaPrevious: (toPreviousAlbum: boolean) => void;
    mediaSeekToTimestamp: (timestamp: number) => void;
    mediaSkipBackward: (offset?: number) => void;
    mediaSkipForward: (offset?: number) => void;
    mediaStop: (options?: { reset?: boolean }) => void;
    mediaToggleMute: () => void;
    mediaTogglePlayPause: () => void;
    moveSelectedTo: (
        items: QueueSong[],
        uniqueId: string,
        edge: 'bottom' | 'top',
        pinAboveUpNext?: boolean,
        space?: QueueSpace,
    ) => void;
    moveSelectedToBottom: (items: QueueSong[], space?: QueueSpace) => void;
    moveSelectedToNext: (items: QueueSong[]) => void;
    moveSelectedToTop: (items: QueueSong[]) => void;
    setCrossfadeDuration: (duration: number) => void;
    setCrossfadeStyle: (style: CrossfadeStyle) => void;
    setPauseOnNextSongEnd: (value: boolean) => void;
    setQueue: (data: Song[], index?: number, position?: number) => void;
    setRepeat: (repeat: PlayerRepeat) => void;
    setShuffle: (shuffle: PlayerShuffle) => void;
    setSpeed: (speed: number) => void;
    setTransitionType: (transitionType: PlayerStyle) => void;
    setVolume: (volume: number) => void;
    shuffleAll: () => void;
    shuffleSelected: (items: QueueSong[]) => void;
    toggleRepeat: () => void;
    toggleShuffle: () => void;
}

interface GroupedQueue {
    groups: { count: number; name: string }[];
    items: QueueSong[];
}

interface PlaybackPosition {
    player: { index: number; shuffle: PlayerShuffle };
    queue: { shuffled: number[] };
}

// Which order a queue edit refers to. 'visible' (UI): the order the queue table renders, which is
// the play order under shuffle with `queueInPlaybackOrder`. 'default' (peer-sync and the phone
// remote): always the default order, because that is the order exchanged with other devices.
type QueueSpace = 'default' | 'visible';

interface State {
    hydrated: boolean;
    // Runtime-only: true once the mpv engine has finished initializing.
    // Top-level keys are not persisted (see partialize), same as `hydrated`.
    mpvInitialized: boolean;
    player: {
        crossfadeDuration: number;
        crossfadeStyle: CrossfadeStyle;
        index: number;
        muted: boolean;
        pauseOnNextSongEnd: boolean;
        playerNum: 1 | 2;
        repeat: PlayerRepeat;
        shuffle: PlayerShuffle;
        speed: number;
        status: PlayerStatus;
        transitionType: PlayerStyle;
        volume: number;
    };
    queue: QueueData;
}

/**
 * Resolves the row index of the currently-playing song WITHIN THE VISIBLE QUEUE
 * (the order the table actually renders). Use this — not the raw
 * `player.index` — for any scroll-to-current / jump-to-current affordance.
 *
 * `player.index` is the PLAYBACK position. When shuffle is on it indexes into
 * `queue.shuffled`, not into the default display order. The visible queue is:
 *   - shuffled order  when `queueInPlaybackOrder` && shuffle on  → row = player.index
 *   - default order   otherwise                                  → row = its default-order index
 *
 * Returns -1 when the index falls outside the visible queue (e.g. empty queue).
 */
export function getVisibleCurrentIndex(
    state: PlaybackPosition & { getVisibleQueue: () => GroupedQueue },
    queueInPlaybackOrder: boolean,
): number {
    const index =
        queueInPlaybackOrder && isShuffleEnabled(state)
            ? state.player.index
            : getCurrentQueueIndex(state);

    return index < 0 || index >= state.getVisibleQueue().items.length ? -1 : index;
}

// Helper function to check if shuffle is enabled
export function isShuffleEnabled(state: {
    player: { shuffle: PlayerShuffle };
    queue: { shuffled: number[] };
}): boolean {
    return state.player.shuffle === PlayerShuffle.TRACK && state.queue.shuffled.length > 0;
}

// Helper function to map shuffled position to actual queue position
export function mapShuffledToQueueIndex(shuffledIndex: number, shuffled: number[]): number {
    if (shuffledIndex >= 0 && shuffledIndex < shuffled.length) {
        return shuffled[shuffledIndex];
    }
    return shuffledIndex;
}

// Helper function to add new indexes to shuffled array after current position
function addIndexesToShuffled(
    shuffled: number[],
    currentShuffledIndex: number,
    newIndexes: number[],
): number[] {
    // Keep everything before and including current position
    const beforeCurrent = shuffled.slice(0, currentShuffledIndex + 1);
    // Shuffle everything after current position plus new indexes
    const afterCurrent = shuffled.slice(currentShuffledIndex + 1);
    const toShuffle = [...afterCurrent, ...newIndexes];
    return [...beforeCurrent, ...shuffleInPlace(toShuffle)];
}

// Helper function to adjust shuffled indexes when items are inserted
function adjustShuffledIndexesForInsertion(
    shuffled: number[],
    insertPosition: number,
    insertCount: number,
): number[] {
    return shuffled.map((idx) => (idx >= insertPosition ? idx + insertCount : idx));
}

/**
 * Snapshot of the current / next / previous songs at the playback position, honouring shuffle
 * and repeat. O(1): songs are looked up by id and the queue is never materialized, so this is
 * safe to run in selectors on every store mutation.
 */
function buildPlayerData(state: Pick<State, 'player' | 'queue'>): PlayerData {
    const { index, playerNum, repeat, status } = state.player;
    const { shuffled } = state.queue;
    const shuffle = isShuffleEnabled(state);
    const length = state.queue.default.length;
    const wrap = repeat === PlayerRepeat.ALL;

    const queueIndex = getCurrentQueueIndex(state);
    const currentSong = getSongAtQueueIndex(state, queueIndex);

    // Default-order indexes of the songs around the playback position.
    let next: number | undefined;
    let previous: number | undefined;
    if (shuffle) {
        next = index + 1 < shuffled.length ? shuffled[index + 1] : wrap ? shuffled[0] : undefined;
        previous = index >= 1 ? shuffled[index - 1] : wrap ? shuffled.at(-1) : undefined;
    } else {
        next = wrap && index === length - 1 ? 0 : index + 1;
        previous = index > 0 ? index - 1 : undefined;
    }

    const nextSong = repeat === PlayerRepeat.ONE ? currentSong : getSongAtQueueIndex(state, next);

    return {
        currentSong,
        index: queueIndex, // The default-order position, for display
        nextSong,
        num: playerNum,
        ...getDualPlayerSongs(playerNum, currentSong, nextSong, repeat),
        previousSong: getSongAtQueueIndex(state, previous),
        queueLength: length,
        status,
    };
}

// Calculates the next index based on repeat mode and current position
function calculateNextIndex(
    currentIndex: number,
    queueLength: number,
    repeat: PlayerRepeat,
): { nextIndex: number; shouldStop: boolean } {
    // The queue can be cleared while a song is still ending
    if (queueLength === 0) return { nextIndex: -1, shouldStop: true };

    if (repeat === PlayerRepeat.ONE) {
        return { nextIndex: currentIndex, shouldStop: false };
    }

    // At the end, repeat-all loops to the first track; repeat-none loops back and stops.
    if (currentIndex === queueLength - 1) {
        return { nextIndex: 0, shouldStop: repeat !== PlayerRepeat.ALL };
    }

    return { nextIndex: currentIndex + 1, shouldStop: false };
}

// Whether a queue edit in `space` has to reorder the play order instead of the default order.
function editsPlayOrder(state: Pick<State, 'player' | 'queue'>, space: QueueSpace): boolean {
    return (
        space === 'visible' &&
        isShuffleEnabled(state) &&
        useSettingsStore.getState().general.queueInPlaybackOrder
    );
}

const isRadioActive = () => Boolean(useRadioPlayerStore.getState().currentStreamUrl);

function clearActiveRadio(): void {
    const radioState = useRadioPlayerStore.getState();
    if (radioState.currentStreamUrl) {
        radioState.actions.clear();
    }
}

function emitPlayerPlayEvent(
    targetSongUniqueId: string | undefined,
    set: (fn: (state: PlayerState) => void) => void,
    get: () => PlayerState,
): void {
    // Clear radio before status changes so onPlayerStatus does not restart the stream.
    clearActiveRadio();

    // If playSongId is provided, find the song and start playback on it
    if (targetSongUniqueId) {
        let playIndex: number | undefined;
        set((state) => {
            const queueIndex = state.queue.default.indexOf(targetSongUniqueId);

            if (queueIndex !== -1) {
                state.player.index = toPlaybackIndex(state, queueIndex);
                syncUpNext(state);
                playIndex = state.player.index;
                state.player.status = PlayerStatus.PLAYING;
                setTimestampStore(0);
            }
        });

        // Emit PLAYER_PLAY event if playback was started
        if (playIndex !== undefined) {
            eventEmitter.emit('PLAYER_PLAY', {
                id: targetSongUniqueId,
                index: playIndex,
            });
        }
    } else {
        // Otherwise, emit PLAYER_PLAY event for current song if available
        const currentState = get();
        const currentSong = currentState.getCurrentSong();

        if (currentSong) {
            eventEmitter.emit('PLAYER_PLAY', {
                id: currentSong._uniqueId,
                index: currentState.player.index,
            });
        }
    }
}

function emitPlayerStop(get: () => PlayerState, reset: boolean): void {
    const currentState = get();
    const currentIndex = currentState.player.index;

    eventEmitter.emit('PLAYER_STOP', {
        id: currentState.getCurrentSong()?._uniqueId,
        index: currentIndex >= 0 ? currentIndex : undefined,
        reset,
    });
}

// Songs were added to a queue without a current song: point at the first one, so that play has
// something to start. STOPPED makes play/pause emit PLAYER_PLAY, which loads it into the engine.
function ensureCurrentSong(state: Pick<State, 'player' | 'queue'>): void {
    if (state.player.index >= 0 || state.queue.default.length === 0) return;
    state.player.index = 0;
    setTimestampStore(0);
    if (!isRadioActive()) state.player.status = PlayerStatus.STOPPED;
}

// Random play order over a queue of `length` songs. When `firstIndex` is a queue index, that song
// leads the order (so the current or chosen song keeps playing while the rest is shuffled).
function generateShuffledIndexes(length: number, firstIndex = -1): number[] {
    const rest = shuffleInPlace(
        Array.from({ length }, (_, i) => i).filter((i) => i !== firstIndex),
    );
    return firstIndex >= 0 && firstIndex < length ? [firstIndex, ...rest] : rest;
}

// Default-order index of the current song (`player.index` is a shuffled position under shuffle).
function getCurrentQueueIndex(state: PlaybackPosition): number {
    return isShuffleEnabled(state)
        ? mapShuffledToQueueIndex(state.player.index, state.queue.shuffled)
        : state.player.index;
}

function getDualPlayerSongs(
    playerNum: 1 | 2,
    currentSong: QueueSong | undefined,
    nextSong: QueueSong | undefined,
    repeat: PlayerRepeat,
): { player1: QueueSong | undefined; player2: QueueSong | undefined } {
    if (repeat === PlayerRepeat.ONE) {
        return {
            player1: playerNum === 1 ? currentSong : undefined,
            player2: playerNum === 2 ? currentSong : undefined,
        };
    }

    return {
        player1: playerNum === 1 ? currentSong : nextSong,
        player2: playerNum === 2 ? currentSong : nextSong,
    };
}

// After the default order was reshuffled: when shuffle is on, draws a fresh play order that starts
// with the current song; otherwise points `player.index` back at the current song.
function reshuffleKeepingCurrent(
    state: Pick<State, 'player' | 'queue'>,
    currentId: string | undefined,
): void {
    const currentIndex = currentId === undefined ? -1 : state.queue.default.indexOf(currentId);

    if (state.player.shuffle === PlayerShuffle.TRACK) {
        state.queue.shuffled = generateShuffledIndexes(state.queue.default.length, currentIndex);
        if (currentIndex !== -1) state.player.index = 0;
    } else if (currentIndex !== -1) {
        state.player.index = currentIndex;
    }
}

// Whether songs added to the queue join the shuffled play order: shuffle is on, including on an
// empty queue (cleared while shuffle was on), whose play order must grow along with it.
function shufflesAddedSongs(state: Pick<State, 'player' | 'queue'>): boolean {
    return (
        isShuffleEnabled(state) ||
        (state.player.shuffle === PlayerShuffle.TRACK && state.queue.default.length === 0)
    );
}

// Playback position (`player.index`) of a default-order queue index.
function toPlaybackIndex(state: Pick<State, 'player' | 'queue'>, queueIndex: number): number {
    if (!isShuffleEnabled(state)) return queueIndex;
    const position = state.queue.shuffled.indexOf(queueIndex);
    return position === -1 ? queueIndex : position;
}

const isUpNextQueueEnabled = () => useSettingsStore.getState().general.upNextQueue;

const sameIds = <T>(a: T[], b: T[]) => a.length === b.length && a.every((v, i) => v === b[i]);

// After songs are dragged or moved in the queue: Up Next songs moved out of the section become
// normal queue items, and moved songs dropped inside it (directly after the current song, after
// a Queue item pinned above the section, or after another Up Next song) join it. `order` is the
// order the songs were moved in.
function regroupUpNext(
    state: Pick<State, 'player' | 'queue'>,
    currentId: string | undefined,
    movedIds: string[],
    order: string[] = state.queue.default,
): void {
    if (state.queue.priority.length === 0) return;

    const moved = new Set(movedIds);
    const kept = new Set(state.queue.priority.filter((id) => !moved.has(id)));

    // Queue items can be pinned between the current song and the Up Next block (dropped on the
    // bottom of the first Queue section). While sitting there they keep the Up Next run going,
    // so a song dropped just above the section still joins it.
    const lastKeptIndex = [...kept].reduce((last, id) => {
        const index = order.indexOf(id);
        return index > last ? index : last;
    }, -1);

    const upNext: string[] = [];
    let previousIsUpNext = false;

    order.forEach((id, index) => {
        if (id === currentId) {
            previousIsUpNext = true;
            return;
        }

        if (kept.has(id)) {
            previousIsUpNext = true;
            upNext.push(id);
            return;
        }

        if (moved.has(id)) {
            if (previousIsUpNext) upNext.push(id);
            return;
        }

        previousIsUpNext = previousIsUpNext && index < lastKeptIndex;
    });

    state.queue.priority = upNext;
    syncUpNext(state);
}

// True when a drop on the bottom edge of the row with `targetUniqueId` lands in the first
// Queue section, above the Up Next block (rows at or below the current song). Dropping there
// should keep the items in the Queue section instead of joining Up Next.
export const isUpNextQueueBoundaryDrop = (
    targetUniqueId: string,
    edge: 'bottom' | 'top',
    space: QueueSpace = 'visible',
): boolean => {
    if (edge !== 'bottom') return false;

    const state = usePlayerStoreBase.getState();
    const { default: defaultIds, shuffled } = state.queue;
    const ids = editsPlayOrder(state, space) ? shuffled.map((i) => defaultIds[i]) : defaultIds;
    const upNext = state.queue.priority;
    const currentId = state.getCurrentSong()?._uniqueId;
    if (upNext.length === 0 || !currentId) return false;

    const rowIndex = ids.indexOf(targetUniqueId);
    const currentIndex = ids.indexOf(currentId);
    const upNextStart = ids.indexOf(upNext[0]);

    return rowIndex >= currentIndex && rowIndex < upNextStart;
};

// Keeps the Up Next songs (queue.priority) as a contiguous block after the current song, in
// both the displayed order and the shuffled play order. Queue items pinned between the current
// song and the block are left in place. Songs that are playing or were removed from the queue
// leave Up Next.
function syncUpNext(state: Pick<State, 'player' | 'queue'>): void {
    const { player, queue } = state;
    if (queue.priority.length === 0) return;

    if (!isUpNextQueueEnabled()) {
        queue.priority = [];
        return;
    }

    const shuffle = isShuffleEnabled(state);
    const playOrder = shuffle ? queue.shuffled.map((i) => queue.default[i]) : queue.default;
    const currentId: string | undefined = playOrder[player.index];
    const inQueue = new Set(queue.default);
    const upNext = queue.priority.filter((id) => id !== currentId && inQueue.has(id));
    const upNextSet = new Set(upNext);

    const placeAfterCurrent = (ids: string[]) => {
        const rest = ids.filter((id) => !upNextSet.has(id));
        const at = currentId === undefined ? 0 : rest.indexOf(currentId) + 1;
        return [...rest.slice(0, at), ...upNext, ...rest.slice(at)];
    };

    // The block stays put only while it sits in front of the current song (queue items pinned
    // between them are allowed). Playing a song at or below the block settles it: the played song
    // and every queue song above it move in front of Up Next, so Up Next keeps playing next.
    const blockIsInFrontOfCurrent = (ids: string[]) => {
        if (upNext.length === 0) return false;

        const start = ids.indexOf(upNext[0]);
        if (start === -1 || !upNext.every((id, offset) => ids[start + offset] === id)) return false;

        const currentIndex = currentId === undefined ? -1 : ids.indexOf(currentId);
        return start > currentIndex;
    };
    const settle = (ids: string[]) => (blockIsInFrontOfCurrent(ids) ? ids : placeAfterCurrent(ids));

    if (!sameIds(upNext, queue.priority)) queue.priority = upNext;

    const newDefault = settle(queue.default);
    if (!sameIds(newDefault, queue.default)) queue.default = newDefault;

    if (shuffle) {
        const newPlayOrder = settle(playOrder);
        const position = new Map(queue.default.map((id, i) => [id, i]));
        const newShuffled = newPlayOrder.map((id) => position.get(id)!);
        if (!sameIds(newShuffled, queue.shuffled)) queue.shuffled = newShuffled;
        if (currentId !== undefined) player.index = newPlayOrder.indexOf(currentId);
    } else if (currentId !== undefined) {
        player.index = newDefault.indexOf(currentId);
    }
}

const initialState: State = {
    hydrated: false,
    mpvInitialized: false,
    player: {
        crossfadeDuration: 5,
        crossfadeStyle: CrossfadeStyle.EQUAL_POWER,
        index: -1,
        muted: false,
        pauseOnNextSongEnd: false,
        playerNum: 1,
        repeat: PlayerRepeat.NONE,
        shuffle: PlayerShuffle.NONE,
        speed: 1,
        status: PlayerStatus.PAUSED,
        transitionType: PlayerStyle.GAPLESS,
        volume: 30,
    },
    queue: {
        default: [],
        priority: [],
        shuffled: [],
        songs: {},
    },
};

export const usePlayerStoreBase = createWithEqualityFn<PlayerState>()(
    persist(
        subscribeWithSelector(
            immer((set, get) => ({
                addToQueueByType: (items, playType, playSongId) => {
                    // Perf: marks a play/enqueue so the logs anchor the
                    // subsequent query + render activity to a play-start.
                    perfLog('play:enqueue', { count: items.length, playType });
                    const newItems = items.map(toQueueSong);
                    const newUniqueIds = newItems.map((item) => item._uniqueId);

                    // Find the target song's uniqueId if playSongId is provided
                    const targetSongUniqueId = playSongId
                        ? newItems.find((item) => item.id === playSongId)?._uniqueId
                        : undefined;

                    if (
                        (playType === Play.NEXT || playType === Play.NEXT_SHUFFLE) &&
                        isUpNextQueueEnabled() &&
                        get().getCurrentSong()
                    ) {
                        set((state) => {
                            newItems.forEach((item) => {
                                state.queue.songs[item._uniqueId] = item;
                            });

                            const ids =
                                playType === Play.NEXT_SHUFFLE
                                    ? shuffleInPlace([...newUniqueIds])
                                    : newUniqueIds;

                            const shuffle = isShuffleEnabled(state);
                            const playOrder = shuffle
                                ? state.queue.shuffled.map((i) => state.queue.default[i])
                                : state.queue.default;
                            const lastUpNext =
                                state.queue.priority[state.queue.priority.length - 1];
                            const lastUpNextPos =
                                lastUpNext === undefined ? -1 : playOrder.indexOf(lastUpNext);
                            const insertPos =
                                lastUpNextPos === -1 ? state.player.index + 1 : lastUpNextPos + 1;

                            if (shuffle) {
                                const oldQueueLength = state.queue.default.length;
                                const newIndexes = ids.map((_, i) => oldQueueLength + i);
                                state.queue.default = [...state.queue.default, ...ids];
                                state.queue.shuffled = [
                                    ...state.queue.shuffled.slice(0, insertPos),
                                    ...newIndexes,
                                    ...state.queue.shuffled.slice(insertPos),
                                ];
                            } else {
                                state.queue.default = [
                                    ...state.queue.default.slice(0, insertPos),
                                    ...ids,
                                    ...state.queue.default.slice(insertPos),
                                ];
                            }

                            state.queue.priority = [...state.queue.priority, ...ids];
                            syncUpNext(state);
                        });
                        return;
                    }

                    switch (playType) {
                        case Play.LAST:
                        case Play.LAST_SHUFFLE: {
                            set((state) => {
                                newItems.forEach((item) => {
                                    state.queue.songs[item._uniqueId] = item;
                                });

                                const ids =
                                    playType === Play.LAST_SHUFFLE
                                        ? shuffleInPlace([...newUniqueIds])
                                        : newUniqueIds;
                                const oldQueueLength = state.queue.default.length;
                                const extendShuffled = shufflesAddedSongs(state);
                                state.queue.default = [...state.queue.default, ...ids];

                                if (extendShuffled) {
                                    // The new songs go to the end of the play order, shuffled
                                    const newIndexes = ids.map((_, i) => oldQueueLength + i);
                                    state.queue.shuffled = [
                                        ...state.queue.shuffled,
                                        ...shuffleInPlace(newIndexes),
                                    ];
                                }
                                ensureCurrentSong(state);
                            });
                            break;
                        }
                        case Play.NEXT:
                        case Play.NEXT_SHUFFLE: {
                            set((state) => {
                                const currentShuffledIndex = state.player.index;
                                newItems.forEach((item) => {
                                    state.queue.songs[item._uniqueId] = item;
                                });

                                const ids =
                                    playType === Play.NEXT_SHUFFLE
                                        ? shuffleInPlace([...newUniqueIds])
                                        : newUniqueIds;
                                const extendShuffled = shufflesAddedSongs(state);

                                // Insert after the current song in the default order. When shuffle
                                // is on but nothing is playing (index -1), shuffled[-1] is undefined
                                // and slice(0, NaN) would drop the queue prefix: insert at the front.
                                const insertPosition = isShuffleEnabled(state)
                                    ? (state.queue.shuffled[currentShuffledIndex] ?? -1) + 1
                                    : currentShuffledIndex + 1;

                                state.queue.default = [
                                    ...state.queue.default.slice(0, insertPosition),
                                    ...ids,
                                    ...state.queue.default.slice(insertPosition),
                                ];

                                if (extendShuffled) {
                                    // Existing indexes shift past the insertion; the new songs
                                    // play directly after the current one, shuffled.
                                    const adjustedShuffled = adjustShuffledIndexesForInsertion(
                                        state.queue.shuffled,
                                        insertPosition,
                                        ids.length,
                                    );
                                    const newIndexes = ids.map((_, i) => insertPosition + i);
                                    state.queue.shuffled = [
                                        ...adjustedShuffled.slice(0, currentShuffledIndex + 1),
                                        ...shuffleInPlace(newIndexes),
                                        ...adjustedShuffled.slice(currentShuffledIndex + 1),
                                    ];
                                }
                                ensureCurrentSong(state);
                            });
                            break;
                        }
                        case Play.NOW:
                        case Play.SHUFFLE: {
                            clearActiveRadio();

                            set((state) => {
                                // Only the new songs and Up Next stay in the queue
                                const { priority, songs } = state.queue;
                                state.queue.songs = toSongMap(newItems);
                                for (const id of priority) {
                                    if (songs[id]) state.queue.songs[id] = songs[id];
                                }

                                const ids =
                                    playType === Play.SHUFFLE
                                        ? shuffleInPlace([...newUniqueIds])
                                        : newUniqueIds;

                                state.player.index = 0;
                                state.player.status = PlayerStatus.PLAYING;
                                state.player.playerNum = 1;
                                setTimestampStore(0);
                                // Up Next carries over to the new queue
                                state.queue.default = [...ids, ...state.queue.priority];

                                if (playType === Play.SHUFFLE) {
                                    // Always maintain shuffled array when using Play.SHUFFLE
                                    state.queue.shuffled = generateShuffledIndexes(ids.length);
                                } else if (state.player.shuffle === PlayerShuffle.TRACK) {
                                    // The song to play (if any) leads the play order
                                    state.queue.shuffled = generateShuffledIndexes(
                                        ids.length,
                                        targetSongUniqueId ? ids.indexOf(targetSongUniqueId) : -1,
                                    );
                                }

                                syncUpNext(state);
                            });

                            emitPlayerPlayEvent(targetSongUniqueId, set, get);
                            break;
                        }
                    }
                },
                addToQueueByUniqueId: (
                    items,
                    uniqueId,
                    edge,
                    playSongId,
                    pinAboveUpNext,
                    space = 'visible',
                ) => {
                    const newItems = items.map(toQueueSong);
                    const newUniqueIds = newItems.map((item) => item._uniqueId);

                    // Find the target song's uniqueId if playSongId is provided
                    const targetSongUniqueId = playSongId
                        ? newItems.find((item) => item.id === playSongId)?._uniqueId
                        : undefined;
                    const currentSongUniqueId = get().getCurrentSong()?._uniqueId;

                    set((state) => {
                        // Add new songs to songs object
                        newItems.forEach((item) => {
                            state.queue.songs[item._uniqueId] = item;
                        });

                        const index = state.queue.default.findIndex((id) => id === uniqueId);

                        const insertIndex = Math.max(0, edge === 'top' ? index : index + 1);

                        const newQueue = [
                            ...state.queue.default.slice(0, insertIndex),
                            ...newUniqueIds,
                            ...state.queue.default.slice(insertIndex),
                        ];

                        state.queue.default = newQueue;

                        if (index !== -1 && editsPlayOrder(state, space)) {
                            // The target row is a play-order position: insert exactly there
                            state.queue.shuffled = adjustShuffledIndexesForInsertion(
                                state.queue.shuffled,
                                insertIndex,
                                newUniqueIds.length,
                            );
                            moveInPlayOrder(
                                state,
                                newUniqueIds,
                                currentSongUniqueId,
                                edge,
                                uniqueId,
                            );
                        } else if (state.player.shuffle === PlayerShuffle.TRACK) {
                            if (currentSongUniqueId && isShuffleEnabled(state)) {
                                // Shift the existing indexes past the insertion and shuffle the
                                // new songs into the not-yet-played part of the play order
                                state.queue.shuffled = addIndexesToShuffled(
                                    adjustShuffledIndexesForInsertion(
                                        state.queue.shuffled,
                                        insertIndex,
                                        newUniqueIds.length,
                                    ),
                                    state.player.index,
                                    newUniqueIds.map((_, i) => insertIndex + i),
                                );
                                recalculatePlayerIndex(state, newQueue);
                            } else {
                                // No current song or no play order yet: draw a fresh one
                                reshuffleKeepingCurrent(state, currentSongUniqueId);
                            }
                            regroupUpNext(state, currentSongUniqueId, newUniqueIds);
                        } else {
                            // Recalculate the player index if we're inserting items above the current index
                            if (insertIndex <= state.player.index) {
                                state.player.index = state.player.index + newUniqueIds.length;
                            }

                            recalculatePlayerIndex(state, newQueue);
                            regroupUpNext(state, currentSongUniqueId, newUniqueIds);
                        }
                        ensureCurrentSong(state);

                        // Dropping on the bottom edge of the last row of the first Queue section keeps
                        // the new songs in Queue, so they must not be pulled into the Up Next block.
                        if (pinAboveUpNext) removeFromUpNext(state, newUniqueIds);
                    });

                    // If playSongId is provided, find the song and start playback on it
                    if (targetSongUniqueId) {
                        emitPlayerPlayEvent(targetSongUniqueId, set, get);
                    }
                },
                clearQueue: () => {
                    set((state) => {
                        state.player.index = -1;
                        state.queue.default = [];
                        state.queue.priority = [];
                        state.queue.shuffled = [];
                        state.queue.songs = {};
                    });
                },
                clearSelected: (items: QueueSong[]) => {
                    const previousId = get().getCurrentSong()?._uniqueId;
                    const uniqueIds = new Set(items.map((item) => item._uniqueId));
                    const isCurrentRemoved = previousId !== undefined && uniqueIds.has(previousId);

                    set((state) => {
                        const oldDefault = [...state.queue.default];
                        const playOrder = isShuffleEnabled(state)
                            ? state.queue.shuffled.map((i) => oldDefault[i])
                            : oldDefault;
                        const keptBeforeCurrent = playOrder
                            .slice(0, Math.max(0, state.player.index))
                            .filter((id) => !uniqueIds.has(id)).length;

                        state.queue.default = oldDefault.filter((id) => !uniqueIds.has(id));

                        if (isShuffleEnabled(state)) {
                            remapShuffledAfterReorder(state, oldDefault, state.queue.default);
                        } else {
                            state.queue.shuffled = [];
                        }

                        cleanupOrphanedSongs(state);

                        // When the current song was removed, this is the song that follows it in
                        // the play order (or the new last song); -1 when the queue is now empty.
                        if (state.player.index >= 0) {
                            state.player.index = Math.min(
                                keptBeforeCurrent,
                                state.queue.default.length - 1,
                            );
                        }

                        if (isCurrentRemoved) {
                            setTimestampStore(0);
                            // The engine still holds the removed song. While paused, STOPPED makes
                            // the next play load the new current song instead of resuming it.
                            if (state.player.status === PlayerStatus.PAUSED && !isRadioActive()) {
                                state.player.status = PlayerStatus.STOPPED;
                            }
                        }
                        syncUpNext(state);
                    });

                    const state = get();
                    const nextId = state.getCurrentSong()?._uniqueId;
                    if (
                        isCurrentRemoved &&
                        nextId &&
                        state.player.status === PlayerStatus.PLAYING &&
                        !isRadioActive()
                    ) {
                        eventEmitter.emit('PLAYER_PLAY', {
                            id: nextId,
                            index: state.player.index,
                        });
                    }
                },
                decreaseVolume: (value: number) => {
                    set((state) => {
                        state.player.volume = Math.max(0, state.player.volume - value);
                    });
                },
                getCurrentSong: () => {
                    // Hot path: called by `usePlayerSong` on every store mutation for every
                    // subscriber, so look the song up directly instead of via `getQueue()`.
                    const state = get();
                    return getSongAtQueueIndex(state, getCurrentQueueIndex(state));
                },
                getPlayerData: () => buildPlayerData(get()),
                getQueue: () => get().getQueueOrder(),
                getQueueOrder: () => {
                    const state = get();
                    const songs = state.queue.songs;
                    const defaultIds = state.queue.default;
                    const defaultQueue: QueueSong[] = [];

                    for (const id of defaultIds) {
                        const song = songs[id];
                        if (song) defaultQueue.push(song);
                    }

                    // Always return original order (shuffle only affects playback, not display)
                    return {
                        groups: [{ count: defaultQueue.length, name: 'All' }],
                        items: defaultQueue,
                    };
                },
                getVisibleQueue: () => {
                    const state = get();
                    const showInPlaybackOrder =
                        useSettingsStore.getState().general.queueInPlaybackOrder;

                    if (!showInPlaybackOrder || !isShuffleEnabled(state)) {
                        return state.getQueue();
                    }

                    // Render items in shuffle order: each entry of state.queue.shuffled is
                    // an index into state.queue.default. Look up each via state.queue.songs.
                    const songs = state.queue.songs;
                    const defaultIds = state.queue.default;
                    const items: QueueSong[] = [];
                    for (const idx of state.queue.shuffled) {
                        const id = defaultIds[idx];
                        const song = id ? songs[id] : undefined;
                        if (song) items.push(song);
                    }

                    return {
                        groups: [{ count: items.length, name: 'All' }],
                        items,
                    };
                },
                increaseVolume: (value: number) => {
                    set((state) => {
                        state.player.volume = Math.min(100, state.player.volume + value);
                    });
                },
                mediaAutoNext: () => {
                    const stateSnapshot = get();
                    const player = stateSnapshot.player;
                    const repeat = player.repeat;
                    const playbackLength = isShuffleEnabled(stateSnapshot)
                        ? stateSnapshot.queue.shuffled.length
                        : stateSnapshot.queue.default.length;

                    const { nextIndex: nextPlaybackIndex, shouldStop } = calculateNextIndex(
                        player.index,
                        playbackLength,
                        repeat,
                    );

                    const isRepeatOne = repeat === PlayerRepeat.ONE;
                    const pauseOnNext = player.pauseOnNextSongEnd;
                    const newStatus = shouldStop
                        ? PlayerStatus.STOPPED
                        : pauseOnNext
                          ? PlayerStatus.PAUSED
                          : PlayerStatus.PLAYING;
                    // Dual web players alternate for gapless/crossfade between tracks. Repeat-one
                    // replays the same track and a stop/pause keeps the current player, so
                    // Chromium stays bound to the same <audio> element and media keys keep working.
                    const shouldSwapPlayer = !isRepeatOne && newStatus === PlayerStatus.PLAYING;

                    set((state) => {
                        state.player.index = nextPlaybackIndex;
                        if (shouldSwapPlayer) {
                            state.player.playerNum = player.playerNum === 1 ? 2 : 1;
                        }
                        setTimestampStore(0);
                        state.player.status = newStatus;

                        if (pauseOnNext) {
                            state.player.pauseOnNextSongEnd = false;
                        }

                        syncUpNext(state);
                    });

                    if (shouldStop) {
                        eventEmitter.emit('PLAYER_SEEK_TO_TIMESTAMP', { timestamp: 0 });
                        emitPlayerStop(get, true);
                    }

                    if (isRepeatOne) {
                        eventEmitter.emit('PLAYER_REPEATED', {
                            index: nextPlaybackIndex,
                        });
                    }

                    return buildPlayerData(get());
                },
                mediaNext: (toNextAlbum) => {
                    const state = get();
                    const currentIndex = state.player.index;
                    const repeat = state.player.repeat;
                    const order = getPlaybackOrder(state);
                    if (order.length === 0) return;
                    const isStopped = state.player.status === PlayerStatus.STOPPED;

                    let nextIndex: number;
                    let shouldStop = false;

                    if (repeat === PlayerRepeat.ONE) {
                        // Manual next while repeat-one is active should still advance in the queue.
                        nextIndex = Math.min(order.length - 1, currentIndex + 1);
                    } else {
                        ({ nextIndex, shouldStop } = calculateNextIndex(
                            currentIndex,
                            order.length,
                            repeat,
                        ));

                        if (toNextAlbum && !shouldStop) {
                            // With a single album in the queue there is no next album: go to the
                            // next song instead of losing the current song (index -1).
                            const nextAlbumIndex = findIndexWithNextAlbum(order, currentIndex);
                            if (nextAlbumIndex !== -1) nextIndex = nextAlbumIndex;
                        }
                    }

                    if (shouldStop) {
                        set((state) => {
                            state.player.index = nextIndex;
                            state.player.status = PlayerStatus.STOPPED;
                            state.player.playerNum = 1;
                            setTimestampStore(0);
                        });
                        eventEmitter.emit('PLAYER_SEEK_TO_TIMESTAMP', { timestamp: 0 });
                        emitPlayerStop(get, true);
                        return;
                    }

                    set((state) => {
                        state.player.index = nextIndex;
                        state.player.playerNum = 1;
                        setTimestampStore(0);

                        if (isStopped) {
                            state.player.status = PlayerStatus.PLAYING;
                        }

                        syncUpNext(state);
                    });

                    eventEmitter.emit('MEDIA_NEXT', {
                        currentIndex,
                        nextIndex: get().player.index,
                    });
                },
                mediaPause: () => {
                    set((state) => {
                        state.player.status = PlayerStatus.PAUSED;
                    });
                },
                mediaPlay: (id?: string) => {
                    let playIndex: number | undefined;

                    // Playing a specific queue song should dismiss radio first.
                    if (id) {
                        clearActiveRadio();
                    }

                    set((state) => {
                        const queueIndex = id ? state.queue.default.indexOf(id) : -1;

                        if (queueIndex !== -1) {
                            state.player.index = toPlaybackIndex(state, queueIndex);
                            syncUpNext(state);
                            playIndex = state.player.index;
                            setTimestampStore(0);
                        }

                        state.player.status = PlayerStatus.PLAYING;
                    });

                    if (id && playIndex !== undefined) {
                        eventEmitter.emit('PLAYER_PLAY', {
                            id,
                            index: playIndex,
                        });
                    }
                },
                mediaPlayByIndex: (index: number) => {
                    let playIndex: number | undefined;
                    let songId: string | undefined;

                    clearActiveRadio();

                    set((state) => {
                        // index is the position in the default order
                        if (index === -1 || index >= state.queue.default.length) {
                            state.player.status = PlayerStatus.PAUSED;
                            return;
                        }

                        songId = state.queue.default[index];
                        state.player.index = toPlaybackIndex(state, index);
                        syncUpNext(state);
                        playIndex = state.player.index;
                        setTimestampStore(0);

                        state.player.status = PlayerStatus.PLAYING;
                    });

                    if (songId && playIndex !== undefined) {
                        eventEmitter.emit('PLAYER_PLAY', {
                            id: songId,
                            index: playIndex,
                        });
                    }
                },
                mediaPrevious: (toPreviousAlbum) => {
                    const state = get();
                    const { index: currentIndex, repeat } = state.player;
                    const order = getPlaybackOrder(state);
                    if (order.length === 0) return;
                    const isFirstTrack = currentIndex === 0;

                    // If timestamp is greater than 10 seconds, restart current song. This also
                    // resets the timestamp store, so a quick second press goes to the previous
                    // song instead of reading the stale position and restarting again.
                    if (useTimestampStoreBase.getState().timestamp > 10) {
                        state.mediaSeekToTimestamp(0);
                        return;
                    }

                    let previousIndex: number;

                    if (repeat === PlayerRepeat.ALL && isFirstTrack) {
                        // Repeat all: wrap to last track when on first track
                        previousIndex = order.length - 1;
                    } else if (repeat === PlayerRepeat.NONE && isFirstTrack) {
                        // Repeat none: stay on first track if already there
                        previousIndex = currentIndex;
                    } else if (toPreviousAlbum) {
                        previousIndex = Math.max(
                            0,
                            findIndexWithPreviousAlbum(order, currentIndex),
                        );
                    } else {
                        // Otherwise, go to previous track
                        previousIndex = Math.max(0, currentIndex - 1);
                    }

                    // Same Chromium Media Session pitfall as mediaNext: a STOPPED→new-src
                    // transition without PLAYING drops OS media-key routing.
                    const resumeFromStopped = state.player.status === PlayerStatus.STOPPED;

                    set((state) => {
                        state.player.index = previousIndex;
                        state.player.playerNum = 1;
                        setTimestampStore(0);
                        if (resumeFromStopped) {
                            state.player.status = PlayerStatus.PLAYING;
                        }

                        syncUpNext(state);
                    });

                    eventEmitter.emit('MEDIA_PREV', {
                        currentIndex,
                        prevIndex: get().player.index,
                    });
                },
                mediaSeekToTimestamp: (timestamp: number) => {
                    // See mediaSkipBackward: update the timestamp store right away to
                    // avoid the stale-read left by the ~500ms engine poll.
                    setTimestampStore(timestamp);
                    eventEmitter.emit('PLAYER_SEEK_TO_TIMESTAMP', { timestamp });
                },
                mediaSkipBackward: (offset?: number) => {
                    const offsetFromSettings =
                        useSettingsStore.getState().general.skipButtons.skipBackwardSeconds;
                    const timeToSkip = offset ?? offsetFromSettings ?? 5;
                    const currentTimestamp = useTimestampStoreBase.getState().timestamp;
                    const newTimestamp = Math.max(0, currentTimestamp - timeToSkip);

                    // Update the timestamp store right away so the UI and any
                    // subsequent seek compute from the new position instead of the
                    // stale value left by the ~500ms engine poll (otherwise mashing
                    // the seek keys repeatedly lands on the same time).
                    setTimestampStore(newTimestamp);
                    eventEmitter.emit('PLAYER_SEEK_TO_TIMESTAMP', { timestamp: newTimestamp });
                },
                mediaSkipForward: (offset?: number) => {
                    const duration = get().getCurrentSong()?.duration;
                    const offsetFromSettings =
                        useSettingsStore.getState().general.skipButtons.skipForwardSeconds;
                    const timeToSkip = offset ?? offsetFromSettings ?? 5;

                    const currentTimestamp = useTimestampStoreBase.getState().timestamp;
                    // When the duration is known, clamp just shy of the end
                    // (duration is ms, the timestamp is seconds). Otherwise
                    // (radio / streams / metadata not loaded yet) advance without
                    // an upper bound instead of no-op'ing - the engine clamps an
                    // over-seek itself. mediaSkipBackward already ignores duration.
                    const newTimestamp = duration
                        ? Math.min(duration / 1000 - 1, currentTimestamp + timeToSkip)
                        : currentTimestamp + timeToSkip;

                    // See mediaSkipBackward: update the timestamp store right away to
                    // avoid the stale-read left by the ~500ms engine poll.
                    setTimestampStore(newTimestamp);
                    eventEmitter.emit('PLAYER_SEEK_TO_TIMESTAMP', { timestamp: newTimestamp });
                },
                mediaStop: (options?: { reset?: boolean }) => {
                    const reset = options?.reset !== false;
                    set((state) => {
                        state.player.status = PlayerStatus.STOPPED;
                        if (reset) {
                            setTimestampStore(0);
                        }
                    });

                    if (reset) {
                        eventEmitter.emit('PLAYER_SEEK_TO_TIMESTAMP', { timestamp: 0 });
                    }

                    emitPlayerStop(get, reset);
                },
                mediaToggleMute: () => {
                    set((state) => {
                        state.player.muted = !state.player.muted;
                    });
                },
                mediaTogglePlayPause: () => {
                    // Restarting from STOPPED (e.g. end of queue) needs a full play
                    // event so engines like mpv can reload the current track — play()
                    // alone is a no-op when mpv's playlist-pos is -1.
                    const wasStopped = get().player.status === PlayerStatus.STOPPED;

                    set((state) => {
                        if (state.player.status === PlayerStatus.PLAYING) {
                            state.player.status = PlayerStatus.PAUSED;
                        } else {
                            state.player.status = PlayerStatus.PLAYING;
                        }
                    });

                    if (wasStopped) {
                        emitPlayerPlayEvent(undefined, set, get);
                    }
                },
                moveSelectedTo: (
                    items: QueueSong[],
                    uniqueId: string,
                    edge: 'bottom' | 'top',
                    pinAboveUpNext = false,
                    space: QueueSpace = 'visible',
                ) => {
                    const itemUniqueIds = items.map((item) => item._uniqueId);
                    const currentId = get().getCurrentSong()?._uniqueId;

                    set((state) => {
                        const existingIds = new Set(Object.keys(state.queue.songs));

                        // Add new songs to songs object (avoiding duplicates)
                        items.forEach((item) => {
                            if (!existingIds.has(item._uniqueId)) {
                                state.queue.songs[item._uniqueId] = item;
                            }
                        });

                        if (editsPlayOrder(state, space)) {
                            moveInPlayOrder(state, itemUniqueIds, currentId, edge, uniqueId);
                        } else {
                            const oldDefault = [...state.queue.default];
                            const newQueue = moveIds(oldDefault, itemUniqueIds, edge, uniqueId);

                            remapShuffledAfterReorder(state, oldDefault, newQueue);
                            state.queue.default = newQueue;
                            recalculatePlayerIndex(state, newQueue);
                            regroupUpNext(state, currentId, itemUniqueIds);
                        }

                        if (pinAboveUpNext) removeFromUpNext(state, itemUniqueIds);
                    });
                },
                moveSelectedToBottom: (items: QueueSong[], space: QueueSpace = 'visible') => {
                    const currentId = get().getCurrentSong()?._uniqueId;
                    set((state) => moveSelectedToEdge(state, items, 'bottom', currentId, space));
                },
                moveSelectedToNext: (items: QueueSong[]) => {
                    set((state) => {
                        const uniqueIds = items.map((item) => item._uniqueId);

                        // Add new songs to songs object
                        items.forEach((item) => {
                            state.queue.songs[item._uniqueId] = item;
                        });

                        const moved = new Set(uniqueIds);
                        const oldDefault = [...state.queue.default];
                        const shuffleOn = isShuffleEnabled(state);
                        const currentTrack = state.getCurrentSong() as QueueSong | undefined;

                        // The insert position is the current song's DEFAULT-order
                        // index; under shuffle `player.index` is a shuffled position,
                        // so resolve through the current track instead.
                        const currentIndex = currentTrack
                            ? oldDefault.findIndex((id) => id === currentTrack._uniqueId)
                            : state.player.index;

                        let beforeCurrent = 0;
                        const filtered = oldDefault.filter((id, idx) => {
                            const shouldMove = moved.has(id);
                            if (shouldMove && idx < currentIndex) {
                                beforeCurrent++;
                            }

                            return !shouldMove;
                        });

                        // For every item that is before the current item, subtract one as
                        // these items will shift the queue up. When Queue items are pinned
                        // above the Up Next block, insert at the top of the block instead so
                        // the new songs stay inside the section's displayed span.
                        const upNextFirst = state.queue.priority[0];
                        const upNextTop =
                            upNextFirst !== undefined ? filtered.indexOf(upNextFirst) : -1;
                        const insertIndex =
                            upNextTop !== -1
                                ? upNextTop
                                : Math.max(0, currentIndex + 1 - beforeCurrent);

                        const newQueue = [
                            ...filtered.slice(0, insertIndex),
                            ...uniqueIds,
                            ...filtered.slice(insertIndex),
                        ];

                        if (shuffleOn) {
                            remapShuffledAfterReorder(state, oldDefault, newQueue);

                            // "Play next" must also hold in playback order: pull the
                            // moved entries out of queue.shuffled and reinsert them
                            // right after the current track, in selection order.
                            const newIndexById = new Map<string, number>();
                            newQueue.forEach((id, idx) => newIndexById.set(id, idx));

                            const movedIndexes = uniqueIds
                                .map((id) => newIndexById.get(id))
                                .filter((idx): idx is number => idx !== undefined);
                            const movedSet = new Set(movedIndexes);
                            const without = state.queue.shuffled.filter(
                                (idx) => !movedSet.has(idx),
                            );

                            const currentNewIndex = currentTrack
                                ? newIndexById.get(currentTrack._uniqueId)
                                : undefined;
                            const currentPosition =
                                currentNewIndex === undefined
                                    ? -1
                                    : without.findIndex((idx) => idx === currentNewIndex);

                            state.queue.shuffled = [
                                ...without.slice(0, currentPosition + 1),
                                ...movedIndexes,
                                ...without.slice(currentPosition + 1),
                            ];
                        }

                        state.queue.default = newQueue;
                        recalculatePlayerIndex(state, newQueue);
                        regroupUpNext(state, get().getCurrentSong()?._uniqueId, uniqueIds);
                    });
                },
                moveSelectedToTop: (items: QueueSong[]) => {
                    const currentId = get().getCurrentSong()?._uniqueId;
                    set((state) => moveSelectedToEdge(state, items, 'top', currentId, 'visible'));
                },
                setQueue: (items, index, position) => {
                    const newItems = items.map(toQueueSong);
                    const newUniqueIds = newItems.map((item) => item._uniqueId);

                    set((state) => {
                        state.queue.songs = toSongMap(newItems);
                        state.player.index = index ?? 0;
                        state.player.status = PlayerStatus.PLAYING;
                        state.player.playerNum = 1;
                        state.queue.default = newUniqueIds;
                        // `index` is a default-order position. Under shuffle, draw a play order
                        // for the new queue that starts there; the old one indexes another queue.
                        state.queue.shuffled = [];
                        reshuffleKeepingCurrent(state, newUniqueIds[state.player.index]);
                        syncUpNext(state);
                    });

                    eventEmitter.emit('QUEUE_RESTORED', {
                        data: items,
                        index: index ?? 0,
                        position: position ?? 0,
                    });
                },
                ...initialState,
                setCrossfadeDuration: (duration: number) => {
                    set((state) => {
                        const normalizedDuration = Math.max(3, Math.min(21, duration));
                        state.player.crossfadeDuration = normalizedDuration;
                    });
                },
                setCrossfadeStyle: (style: CrossfadeStyle) => {
                    set((state) => {
                        state.player.crossfadeStyle = style;
                    });
                },
                setPauseOnNextSongEnd: (value: boolean) => {
                    set((state) => {
                        state.player.pauseOnNextSongEnd = value;
                    });
                },
                setRepeat: (repeat: PlayerRepeat) => {
                    set((state) => {
                        state.player.repeat = repeat;
                    });
                },
                setShuffle: (shuffle: PlayerShuffle) => {
                    set((state) => {
                        // Default-order index of the current song: `player.index` is a shuffled
                        // position when shuffle is already on (e.g. a remote "shuffle on" while on)
                        const currentQueueIndex = getCurrentQueueIndex(state);

                        state.player.shuffle = shuffle;

                        if (shuffle === PlayerShuffle.TRACK) {
                            state.queue.shuffled = generateShuffledIndexes(
                                state.queue.default.length,
                            );
                            const shuffledPosition =
                                state.queue.shuffled.indexOf(currentQueueIndex);
                            if (shuffledPosition !== -1) {
                                state.player.index = shuffledPosition;
                            }
                        } else {
                            state.player.index = currentQueueIndex;
                            state.queue.shuffled = [];
                        }
                        cleanupOrphanedSongs(state);
                        syncUpNext(state);
                    });
                },
                setSpeed: (speed: number) => {
                    set((state) => {
                        const normalizedSpeed = Math.max(0.5, Math.min(2, speed));
                        state.player.speed = normalizedSpeed;
                    });
                },
                setTransitionType: (transitionType: PlayerStyle) => {
                    set((state) => {
                        state.player.transitionType = transitionType;
                    });
                },
                setVolume: (volume: number) => {
                    set((state) => {
                        state.player.volume = Math.min(100, Math.max(0, volume));
                    });
                },
                shuffleAll: () => {
                    const currentId = get().getCurrentSong()?._uniqueId;

                    set((state) => {
                        const ids = state.queue.default;
                        const currentIndex = currentId === undefined ? -1 : ids.indexOf(currentId);

                        // Keep the current song in place and shuffle the songs around it
                        state.queue.default =
                            currentIndex === -1
                                ? shuffleInPlace([...ids])
                                : [
                                      ...shuffleInPlace(ids.slice(0, currentIndex)),
                                      ids[currentIndex],
                                      ...shuffleInPlace(ids.slice(currentIndex + 1)),
                                  ];

                        reshuffleKeepingCurrent(state, currentId);
                        syncUpNext(state);
                    });
                },
                shuffleSelected: (items: QueueSong[]) => {
                    const currentId = get().getCurrentSong()?._uniqueId;

                    set((state) => {
                        const selectedIds = new Set(items.map((item) => item._uniqueId));

                        // Positions of the selected items in the default queue, in order
                        const selectedPositions: number[] = [];
                        state.queue.default.forEach((id, pos) => {
                            if (selectedIds.has(id)) selectedPositions.push(pos);
                        });

                        if (selectedPositions.length === 0) {
                            return;
                        }

                        // Shuffle the selected items among their own positions
                        const shuffledItems = shuffleInPlace(
                            selectedPositions.map((pos) => state.queue.default[pos]),
                        );
                        const newDefaultQueue = [...state.queue.default];
                        selectedPositions.forEach((pos, i) => {
                            newDefaultQueue[pos] = shuffledItems[i];
                        });

                        state.queue.default = newDefaultQueue;
                        reshuffleKeepingCurrent(state, currentId);
                        syncUpNext(state);
                    });
                },
                toggleRepeat: () => {
                    set((state) => {
                        if (state.player.repeat === PlayerRepeat.NONE) {
                            state.player.repeat = PlayerRepeat.ONE;
                        } else if (state.player.repeat === PlayerRepeat.ONE) {
                            state.player.repeat = PlayerRepeat.ALL;
                        } else {
                            state.player.repeat = PlayerRepeat.NONE;
                        }
                    });
                },
                toggleShuffle: () => {
                    set((state) => {
                        const currentIndex = state.player.index;

                        if (state.player.shuffle === PlayerShuffle.TRACK) {
                            // Disabling shuffle: convert the shuffled position back to the queue
                            if (currentIndex >= 0 && currentIndex < state.queue.shuffled.length) {
                                state.player.index = state.queue.shuffled[currentIndex];
                            }
                            state.player.shuffle = PlayerShuffle.NONE;
                            state.queue.shuffled = [];
                        } else {
                            // Enabling shuffle: the current track leads the shuffled play order
                            const length = state.queue.default.length;
                            state.player.shuffle = PlayerShuffle.TRACK;
                            state.queue.shuffled = generateShuffledIndexes(length, currentIndex);
                            if (currentIndex >= 0 && currentIndex < length) {
                                state.player.index = 0;
                            }
                        }
                        syncUpNext(state);
                    });
                },
            })),
        ),
        {
            merge: (persistedState: any, currentState: any) => {
                // One level deep per slice: a deep merge would clone every song of the queue.
                const player = { ...currentState.player, ...persistedState?.player };
                player.volume = Math.min(100, Math.max(0, player.volume));
                // The sleep timer that sets this flag does not survive a restart
                player.pauseOnNextSongEnd = false;

                // Filled in place: `playerStoreStorage` recognizes the queue it just loaded by
                // reference and does not write it back.
                const queue = persistedState?.queue
                    ? Object.assign(persistedState.queue, {
                          ...currentState.queue,
                          ...persistedState.queue,
                      })
                    : currentState.queue;
                // Older versions could store index 0 for an empty queue
                if (queue.default.length === 0) player.index = -1;

                return { ...currentState, ...persistedState, player, queue };
            },
            migrate: async (persistedState, oldVersion) => {
                if (oldVersion < 3) {
                    return {} as PlayerState;
                }

                if (oldVersion === 3) {
                    await migratePlayerStorePersist('player-store');
                    return persistedState as Partial<PlayerState>;
                }

                return persistedState as Partial<PlayerState>;
            },
            name: 'player-store',
            onRehydrateStorage: () => (state) => {
                if (!state) return;
                // The app was closed during a DLNA cast: go back to the local volume and engine.
                const { actions, playback } = useSettingsStore.getState();
                const { previousLocalVolume, previousPlayerType, type } = playback;
                const wasCasting = type === PlayerType.DLNA;
                if (wasCasting && previousLocalVolume !== undefined) {
                    state.player.volume = Math.min(100, Math.max(0, previousLocalVolume));
                }
                if (wasCasting || previousLocalVolume !== undefined) {
                    const localType =
                        !previousPlayerType || previousPlayerType === PlayerType.DLNA
                            ? PlayerType.WEB
                            : previousPlayerType;
                    actions.setSettings({
                        playback: {
                            previousLocalVolume: undefined,
                            previousPlayerType: undefined,
                            type: wasCasting ? localType : type,
                        },
                    });
                }
                usePlayerStoreBase.setState({ hydrated: true });
            },
            partialize: (state) => {
                const shouldRestorePlayQueue = useSettingsStore.getState().general.resume;

                // Exclude playerNum, status and pauseOnNextSongEnd from stored player object
                // These are not needed to be stored since they are ephemeral properties
                // Note: timestamp is now in a separate store and doesn't need to be excluded here
                const excludedPlayerKeys = ['pauseOnNextSongEnd', 'playerNum', 'status'];

                // If we're not restoring the play queue, we don't need the index property
                // (it is meaningless without the queue)
                if (!shouldRestorePlayQueue) {
                    excludedPlayerKeys.push('index');
                }

                const player = Object.fromEntries(
                    Object.entries(state.player).filter(
                        ([key]) => !excludedPlayerKeys.includes(key),
                    ),
                ) as typeof state.player;

                if (!shouldRestorePlayQueue) {
                    return { player };
                }

                // Queue pruning and IDB writes are handled in `playerStoreStorage` so we only
                // serialize the large queue when the queue slice reference actually changes.
                return { player, queue: state.queue };
            },
            storage: playerStoreStorage,
            version: 4,
        },
    ),
);

export const usePlayerStore = createSelectors(usePlayerStoreBase);

export const usePlayerActions = () => {
    const actions = usePlayerStoreBase(
        useShallow((state) => ({
            addToQueueByType: state.addToQueueByType,
            addToQueueByUniqueId: state.addToQueueByUniqueId,
            clearQueue: state.clearQueue,
            clearSelected: state.clearSelected,
            decreaseVolume: state.decreaseVolume,
            getQueue: state.getQueue,
            getVisibleQueue: state.getVisibleQueue,
            increaseVolume: state.increaseVolume,
            mediaAutoNext: state.mediaAutoNext,
            mediaNext: state.mediaNext,
            mediaPause: state.mediaPause,
            mediaPlay: state.mediaPlay,
            mediaPlayByIndex: state.mediaPlayByIndex,
            mediaPrevious: state.mediaPrevious,
            mediaSeekToTimestamp: state.mediaSeekToTimestamp,
            mediaSkipBackward: state.mediaSkipBackward,
            mediaSkipForward: state.mediaSkipForward,
            mediaStop: state.mediaStop,
            mediaToggleMute: state.mediaToggleMute,
            mediaTogglePlayPause: state.mediaTogglePlayPause,
            moveSelectedTo: state.moveSelectedTo,
            moveSelectedToBottom: state.moveSelectedToBottom,
            moveSelectedToNext: state.moveSelectedToNext,
            moveSelectedToTop: state.moveSelectedToTop,
            setCrossfadeDuration: state.setCrossfadeDuration,
            setCrossfadeStyle: state.setCrossfadeStyle,
            setPauseOnNextSongEnd: state.setPauseOnNextSongEnd,
            setQueue: state.setQueue,
            setRepeat: state.setRepeat,
            setShuffle: state.setShuffle,
            setSpeed: state.setSpeed,
            setTransitionType: state.setTransitionType,
            setVolume: state.setVolume,
            shuffleAll: state.shuffleAll,
            shuffleSelected: state.shuffleSelected,
            toggleRepeat: state.toggleRepeat,
            toggleShuffle: state.toggleShuffle,
        })),
    );

    return useMemo(
        () => ({
            ...actions,
            setTimestamp: setTimestampStore,
        }),
        [actions],
    );
};

export type AddToQueueByPlayType = Play;

export type AddToQueueByUniqueId = {
    edge: 'bottom' | 'left' | 'right' | 'top' | null;
    pinAboveUpNext?: boolean;
    uniqueId: string;
};

export type AddToQueueOptions = {
    filter?: (song: Song) => boolean;
    skipConfirmation?: boolean;
};

export type AddToQueueType = AddToQueueByPlayType | AddToQueueByUniqueId;

export async function addToQueueByData(type: AddToQueueType, data: Song[]) {
    const items = data.map(toQueueSong);

    if (typeof type === 'string') {
        usePlayerStoreBase.getState().addToQueueByType(items, type);
    } else {
        const normalizedEdge = type.edge === 'top' ? 'top' : 'bottom';
        usePlayerStoreBase
            .getState()
            .addToQueueByUniqueId(
                items,
                type.uniqueId,
                normalizedEdge,
                undefined,
                type.pinAboveUpNext,
            );
    }
}

export const subscribePlayerQueue = (
    onChange: (queue: QueueData, prevQueue: QueueData) => void,
) => {
    return usePlayerStoreBase.subscribe(
        (state) => state.queue,
        (queue, prevQueue) => {
            onChange(queue, prevQueue);
        },
    );
};

export const subscribeCurrentTrack = (
    onChange: (
        properties: { index: number; song: QueueSong | undefined },
        prev: { index: number; song: QueueSong | undefined },
    ) => void,
) => {
    const resolveSong = (sel: {
        index: number;
        songId: string | undefined;
    }): { index: number; song: QueueSong | undefined } => {
        const song =
            sel.songId !== undefined
                ? usePlayerStoreBase.getState().queue.songs[sel.songId]
                : undefined;
        return { index: sel.index, song };
    };

    return usePlayerStoreBase.subscribe(
        // Index-only selector: this fires on every position tick, so it must
        // stay cheap. Resolve just the songId (the id at the current default
        // position) instead of rebuilding the entire queue array via getQueue().
        (state) => {
            const index = getCurrentQueueIndex(state);
            return { index, songId: state.queue.default[index] };
        },
        // The full QueueSong is resolved here, in the change callback, which
        // fires rarely (only when the equalityFn below reports a change).
        (sel, prevSel) => {
            onChange(resolveSong(sel), resolveSong(prevSel));
        },
        {
            equalityFn: (a, b) => {
                return a.songId === b.songId;
            },
        },
    );
};

export const subscribeNextSongInsertion = (onChange: (song: QueueSong | undefined) => void) => {
    return usePlayerStoreBase.subscribe(
        (state) => {
            const { currentSong, nextSong } = buildPlayerData(state);
            return { currentUniqueId: currentSong?._uniqueId, nextSong };
        },
        (current, prev) => {
            if (!prev) {
                return;
            }

            // Still on the same track, but the upcoming song changed (queue edit: insert, reorder, etc.).
            // Do not require the current track's queue index to stay fixed — e.g. inserting *before* the
            // current item shifts its index in `queue.default`, and the old check missed that case.
            const sameTrackStillPlaying =
                current.currentUniqueId !== undefined &&
                current.currentUniqueId === prev.currentUniqueId;

            if (sameTrackStillPlaying && current.nextSong?._uniqueId !== prev.nextSong?._uniqueId) {
                onChange(current.nextSong);
            }
        },
        {
            // Always allow the subscription to fire so we can check conditions in the callback
            equalityFn: () => false,
        },
    );
};

export const subscribePlayerVolume = (
    onChange: (properties: { volume: number }, prev: { volume: number }) => void,
) => {
    return usePlayerStoreBase.subscribe(
        (state) => state.player.volume,
        (volume, prevVolume) => {
            onChange({ volume }, { volume: prevVolume });
        },
    );
};

export const subscribePlayerStatus = (
    onChange: (properties: { status: PlayerStatus }, prev: { status: PlayerStatus }) => void,
) => {
    return usePlayerStoreBase.subscribe(
        (state) => state.player.status,
        (status, prevStatus) => {
            onChange({ status }, { status: prevStatus });
        },
    );
};

export const subscribePlayerMute = (
    onChange: (properties: { muted: boolean }, prev: { muted: boolean }) => void,
) => {
    return usePlayerStoreBase.subscribe(
        (state) => state.player.muted,
        (muted, prevMuted) => {
            onChange({ muted }, { muted: prevMuted });
        },
    );
};

export const subscribePlayerSpeed = (
    onChange: (properties: { speed: number }, prev: { speed: number }) => void,
) => {
    return usePlayerStoreBase.subscribe(
        (state) => state.player.speed,
        (speed, prevSpeed) => {
            onChange({ speed }, { speed: prevSpeed });
        },
    );
};

export const subscribePlayerRepeat = (
    onChange: (properties: { repeat: PlayerRepeat }, prev: { repeat: PlayerRepeat }) => void,
) => {
    return usePlayerStoreBase.subscribe(
        (state) => state.player.repeat,
        (repeat, prevRepeat) => {
            onChange({ repeat }, { repeat: prevRepeat });
        },
    );
};

export const subscribePlayerShuffle = (
    onChange: (properties: { shuffle: PlayerShuffle }, prev: { shuffle: PlayerShuffle }) => void,
) => {
    return usePlayerStoreBase.subscribe(
        (state) => state.player.shuffle,
        (shuffle, prevShuffle) => {
            onChange({ shuffle }, { shuffle: prevShuffle });
        },
    );
};

export const subscribeQueueCleared = (onChange: () => void) => {
    return usePlayerStoreBase.subscribe(
        (state) => state.queue,
        (queue, prevQueue) => {
            // Detect if queue became empty
            const wasNotEmpty = prevQueue.default.length > 0;
            const isEmpty = queue.default.length === 0;

            if (wasNotEmpty && isEmpty) {
                onChange();
            }
        },
    );
};

export const usePlayerProperties = () => {
    return usePlayerStoreBase(
        useShallow((state) => ({
            crossfadeDuration: state.player.crossfadeDuration,
            crossfadeStyle: state.player.crossfadeStyle,
            isMuted: state.player.muted,
            playerNum: state.player.playerNum,
            repeat: state.player.repeat,
            shuffle: state.player.shuffle,
            speed: state.player.speed,
            status: state.player.status,
            transitionType: state.player.transitionType,
            volume: state.player.volume,
        })),
    );
};

/**
 * O(1) lookup into the song map by default-queue index. Returns undefined for
 * out-of-range indices or missing songs. Used by the selectors below to avoid
 * materializing the full queue items array on every store mutation.
 */
function getSongAtQueueIndex(
    state: { queue: { default: string[]; songs: Record<string, QueueSong> } },
    queueIndex: number | undefined,
): QueueSong | undefined {
    const uniqueId = queueIndex === undefined ? undefined : state.queue.default[queueIndex];
    return uniqueId ? state.queue.songs[uniqueId] : undefined;
}

export const usePlayerData = (): PlayerData => {
    return usePlayerStoreBase(useShallow(buildPlayerData));
};

/**
 * Leaf selector for the dual-player audio orchestrator. The audio player only
 * needs the active player index, the two side songs, and the play/pause status;
 * subscribing to the full `usePlayerData` payload would re-render the player on
 * every shuffle/repeat/queueLength change, which during a heavy session means
 * tearing down progress callbacks and re-binding react-player props on every
 * insert into the queue. Returning the narrow tuple keeps re-renders pinned to
 * the four fields that actually drive audio output.
 */
export const usePlayerCoreData = (): {
    num: 1 | 2;
    player1: QueueSong | undefined;
    player2: QueueSong | undefined;
    status: PlayerStatus;
} => {
    return usePlayerStoreBase(
        useShallow((state) => {
            const { num, player1, player2, status } = buildPlayerData(state);
            return { num, player1, player2, status };
        }),
    );
};

/**
 * Transition-specific subset of player properties: anything that the dual-player
 * progress callbacks need to compute crossfade/gapless timing. Avoids
 * re-rendering when unrelated `usePlayerProperties` fields change (e.g. mute,
 * shuffle, repeat). Kept separate from `usePlayerCoreData` because these change
 * on user-config, not on track change.
 */
export const usePlayerTransition = (): {
    crossfadeDuration: number;
    crossfadeStyle: CrossfadeStyle;
    speed: number;
    transitionType: PlayerStyle;
} => {
    return usePlayerStoreBase(
        useShallow((state) => ({
            crossfadeDuration: state.player.crossfadeDuration,
            crossfadeStyle: state.player.crossfadeStyle,
            speed: state.player.speed,
            transitionType: state.player.transitionType,
        })),
    );
};

/**
 * Audio-player-only subset: current song + status. Used by single-stream
 * back-ends (mpv, etc.) that don't need the next song.
 */
export const useActiveSongStatus = (): {
    currentSong: QueueSong | undefined;
    status: PlayerStatus;
} => {
    return usePlayerStoreBase(
        useShallow((state) => ({
            currentSong: getSongAtQueueIndex(state, getCurrentQueueIndex(state)),
            status: state.player.status,
        })),
    );
};

// Replaces the queued songs that match with their patched copy. The matches are looked up outside
// immer, which would otherwise create a draft for every song in the queue; without a match nothing
// is set, so the queue is not written to storage either. `saveNow` is for changes the user makes;
// the others come with every played song, and their write may wait (see `playerStoreStorage`).
function patchQueueSongs(
    matches: (song: QueueSong) => boolean,
    patch: (song: QueueSong) => QueueSong,
    saveNow = false,
): void {
    const songs = Object.values(usePlayerStoreBase.getState().queue.songs).filter(matches);
    if (songs.length === 0) return;

    usePlayerStoreBase.setState((state) => {
        for (const song of songs) state.queue.songs[song._uniqueId] = patch(song);
    });
    // In a later task: serializing a long queue would delay the click that caused the change
    if (saveNow) setTimeout(flushPlayerStore);
}

export const updateQueueFavorites = (ids: string[], favorite: boolean) => {
    const idSet = new Set(ids);
    patchQueueSongs(
        (song) => idSet.has(song.id) && song.userFavorite !== favorite,
        (song) => ({ ...song, userFavorite: favorite }),
        true,
    );
};

export const updateQueueRatings = (ids: string[], rating: null | number) => {
    const idSet = new Set(ids);
    patchQueueSongs(
        (song) => idSet.has(song.id) && song.userRating !== rating,
        (song) => ({ ...song, userRating: rating }),
        true,
    );
};

export const incrementQueuePlayCount = (ids: string[]) => {
    const idSet = new Set(ids);
    patchQueueSongs(
        (song) => idSet.has(song.id),
        (song) => ({ ...song, playCount: (song.playCount || 0) + 1 }),
    );
};

export const updateQueueSong = (songId: string, updatedSong: Song) => {
    patchQueueSongs(
        (song) => song.id === songId,
        ({ _contextPlaylistId, _uniqueId }) => ({ ...updatedSong, _contextPlaylistId, _uniqueId }),
    );
};

export const useCurrentPlaylistContextId = () => {
    return usePlayerStoreBase((state) => state.getCurrentSong()?._contextPlaylistId ?? null);
};

export const usePlayerMuted = () => {
    return usePlayerStoreBase((state) => state.player.muted);
};

export const usePlayerRepeat = () => {
    return usePlayerStoreBase((state) => state.player.repeat);
};

export const usePlayerShuffle = () => {
    return usePlayerStoreBase((state) => state.player.shuffle);
};

export const usePlayerStatus = () => {
    return usePlayerStoreBase((state) => state.player.status);
};

export const usePlayerHydrated = () => {
    return usePlayerStoreBase((state) => state.hydrated);
};

export const useMpvInitialized = () => {
    return usePlayerStoreBase((state) => state.mpvInitialized);
};

export const setMpvInitialized = (mpvInitialized: boolean) => {
    usePlayerStoreBase.setState({ mpvInitialized });
};

export const usePlayerVolume = () => {
    return usePlayerStoreBase((state) => state.player.volume);
};

export const usePlayerSpeed = () => {
    return usePlayerStoreBase((state) => state.player.speed);
};

export const usePlayerSong = () => {
    return usePlayerStoreBase(
        (state) => {
            return state.getCurrentSong();
        },
        (prev, next) => {
            return (
                prev?._uniqueId === next?._uniqueId &&
                prev?.userFavorite === next?.userFavorite &&
                prev?.userRating === next?.userRating &&
                // Displayed metadata, which updateQueueSong refreshes when the song starts
                prev?.name === next?.name &&
                prev?.album === next?.album &&
                prev?.albumId === next?.albumId &&
                prev?.artistName === next?.artistName &&
                prev?.imageId === next?.imageId &&
                prev?.imageUrl === next?.imageUrl
            );
        },
    );
};

export const usePlayerSongProperties = <T extends keyof QueueSong>(
    properties: T[],
): Partial<Pick<QueueSong, T>> => {
    return usePlayerStoreBase(
        useShallow((state) => {
            const song = state.getCurrentSong();
            if (!song) {
                return {};
            }

            const result = {} as Pick<QueueSong, T>;

            for (const prop of properties) {
                result[prop] = song[prop];
            }
            return result;
        }),
    );
};

export const usePlayerNum = () => {
    return usePlayerStoreBase((state) => state.player.playerNum);
};

// Drops the songs that left the queue from the song map.
function cleanupOrphanedSongs(state: Pick<State, 'queue'>): void {
    const queueIds = new Set(state.queue.default);
    for (const id of Object.keys(state.queue.songs)) {
        if (!queueIds.has(id)) delete state.queue.songs[id];
    }
}

// Index of the first song of the next album after `currentIndex`. From the last album it wraps to
// the first song of another album at the start; -1 when every song is from the current album.
function findIndexWithNextAlbum(queueItems: QueueSong[], currentIndex: number): number {
    const albumId = queueItems[currentIndex]?.albumId;
    const isOtherAlbum = (item: QueueSong) => item.albumId !== albumId;
    const ahead = queueItems.findIndex((item, index) => index > currentIndex && isOtherAlbum(item));
    return ahead !== -1 ? ahead : queueItems.findIndex(isOtherAlbum);
}

function findIndexWithPreviousAlbum(queueItems: QueueSong[], currentIndex: number) {
    const queueBeforeCurrent = queueItems.slice(0, currentIndex);
    const currentItem = queueItems[currentIndex];

    const previousAlbumIdInQueue = queueBeforeCurrent.findLast(
        (i) => i.albumId !== currentItem?.albumId,
    )?.albumId;

    let prevIndex = -1;

    if (previousAlbumIdInQueue) {
        for (let index = queueBeforeCurrent.length - 1; index > -1; index--) {
            const element = queueBeforeCurrent[index];
            if (element.albumId === previousAlbumIdInQueue) {
                prevIndex = index;
            }
            if (prevIndex > -1 && element.albumId !== previousAlbumIdInQueue) {
                break;
            }
        }
    }

    return prevIndex;
}

// The queue's songs in the order they play, so positions line up with `player.index`.
function getPlaybackOrder(state: Pick<State, 'player' | 'queue'>): QueueSong[] {
    const { default: ids, shuffled, songs } = state.queue;
    const playIds = isShuffleEnabled(state) ? shuffled.map((idx) => ids[idx]) : ids;
    const items: QueueSong[] = [];
    for (const id of playIds) {
        const song = songs[id];
        if (song) items.push(song);
    }
    return items;
}

// Moves `movedIds` within `order` to the `edge` of the target, or of the whole order without one.
function moveIds(
    order: string[],
    movedIds: string[],
    edge: 'bottom' | 'top',
    targetId?: string,
): string[] {
    const moved = new Set(movedIds);
    const isKept = (id: string) => !moved.has(id);
    const target = targetId === undefined ? -1 : order.indexOf(targetId);
    const end = target === -1 ? order.length : target + 1;
    const at = edge === 'top' ? Math.max(0, target) : end;

    return [...order.slice(0, at).filter(isKept), ...movedIds, ...order.slice(at).filter(isKept)];
}

// Moves songs within the shuffled play order. Songs that are new to the queue are appended to the
// default order, which is otherwise left alone.
function moveInPlayOrder(
    state: PlayerState,
    movedIds: string[],
    currentId: string | undefined,
    edge: 'bottom' | 'top',
    targetId?: string,
) {
    const { queue } = state;
    const known = new Set(queue.default);
    const added = movedIds.filter((id) => !known.has(id));
    if (added.length > 0) queue.default = [...queue.default, ...added];

    const oldPlayOrder = queue.shuffled.map((i) => queue.default[i]);
    const playOrder = moveIds(oldPlayOrder, movedIds, edge, targetId);
    const indexById = new Map(queue.default.map((id, i) => [id, i]));
    queue.shuffled = playOrder.map((id) => indexById.get(id)!);

    recalculatePlayerIndex(state, queue.default);
    regroupUpNext(state, currentId, movedIds, playOrder);
}

// Moves songs to the top or bottom of the order the user sees. In the default order this leaves
// the shuffled play order pointing at the same songs.
function moveSelectedToEdge(
    state: PlayerState,
    items: QueueSong[],
    edge: 'bottom' | 'top',
    currentId: string | undefined,
    space: QueueSpace,
) {
    const uniqueIds = items.map((item) => item._uniqueId);

    // Add new songs to songs object
    items.forEach((item) => {
        state.queue.songs[item._uniqueId] = item;
    });

    if (editsPlayOrder(state, space)) {
        moveInPlayOrder(state, uniqueIds, currentId, edge);
        return;
    }

    const oldDefault = [...state.queue.default];
    const newQueue = moveIds(oldDefault, uniqueIds, edge);

    remapShuffledAfterReorder(state, oldDefault, newQueue);
    state.queue.default = newQueue;
    recalculatePlayerIndex(state, newQueue);
    regroupUpNext(state, currentId, uniqueIds);
}

function recalculatePlayerIndex(state: any, queue: string[]) {
    const currentTrack = state.getCurrentSong() as QueueSong | undefined;

    if (!currentTrack) {
        return;
    }

    const index = queue.findIndex((id) => id === currentTrack._uniqueId);

    // Under shuffle, `player.index` is a position WITHIN queue.shuffled (which
    // must already be remapped to the new default order before calling this),
    // not a default-order position.
    if (isShuffleEnabled(state)) {
        const shuffledPosition = state.queue.shuffled.findIndex((idx: number) => idx === index);
        state.player.index = Math.max(0, shuffledPosition);
    } else {
        state.player.index = Math.max(0, index);
    }
}

// Rebuilds queue.shuffled after queue.default was reordered from `oldDefault`
// to `newDefault`, keeping every shuffled entry pointing at the same song.
// Entries whose song was removed are dropped; songs new to the queue are
// shuffled into the not-yet-played region after the current track.
function remapShuffledAfterReorder(state: any, oldDefault: string[], newDefault: string[]) {
    if (!isShuffleEnabled(state)) {
        return;
    }

    const newIndexById = new Map<string, number>();
    newDefault.forEach((id, idx) => newIndexById.set(id, idx));

    const seen = new Set<number>();
    const remapped: number[] = [];
    for (const oldIdx of state.queue.shuffled as number[]) {
        const id = oldDefault[oldIdx];
        const newIdx = id === undefined ? undefined : newIndexById.get(id);
        if (newIdx !== undefined && !seen.has(newIdx)) {
            seen.add(newIdx);
            remapped.push(newIdx);
        }
    }

    const added: number[] = [];
    for (let idx = 0; idx < newDefault.length; idx += 1) {
        if (!seen.has(idx)) added.push(idx);
    }

    if (added.length > 0) {
        const currentTrack = state.getCurrentSong() as QueueSong | undefined;
        const currentNewIndex = currentTrack ? newIndexById.get(currentTrack._uniqueId) : undefined;
        const currentPosition =
            currentNewIndex === undefined
                ? -1
                : remapped.findIndex((idx) => idx === currentNewIndex);
        state.queue.shuffled = addIndexesToShuffled(remapped, currentPosition, added);
    } else {
        state.queue.shuffled = remapped;
    }
}

function removeFromUpNext(state: Pick<State, 'queue'>, ids: string[]): void {
    const removed = new Set(ids);
    state.queue.priority = state.queue.priority.filter((id) => !removed.has(id));
}

function toQueueSong(item: Song): QueueSong {
    return {
        ...item,
        _uniqueId: nanoid(),
    };
}

const toSongMap = (songs: QueueSong[]): Record<string, QueueSong> =>
    Object.fromEntries(songs.map((song) => [song._uniqueId, song]));
