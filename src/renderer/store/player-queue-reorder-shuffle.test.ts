// Regression tests for queue reorder/remove while shuffle is ON.
//
// Coordinate model: `queue.shuffled[]` holds indexes INTO `queue.default`, and
// `player.index` is a position WITHIN `queue.shuffled` (see getCurrentSong).
// The moveSelected* actions used to rebuild `queue.default` without remapping
// `queue.shuffled`, and the shared recalculatePlayerIndex wrote a DEFAULT-order
// position into `player.index` — both corrupt playback under shuffle, so the
// wrong song plays after any reorder/remove.
//
// Semantics under shuffle:
//   - moveSelectedToTop/Bottom + drag in the default-order view reorder the
//     DISPLAY (default) order only; the playback (shuffled) order keeps
//     pointing at the same songs.
//   - moveSelectedToNext repositions the selection in BOTH orders — the songs
//     must actually play next.
//   - drag while the queue renders in playback order (queueInPlaybackOrder +
//     shuffle) reorders the SHUFFLED order — you reorder what you see.
//   - after every mutation the current song stays current.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { eventEmitter } from '/@/renderer/events/event-emitter';
import {
    incrementQueuePlayCount,
    isUpNextQueueBoundaryDrop,
    updateQueueFavorites,
    usePlayerStoreBase,
} from '/@/renderer/store/player.store';
import { useSettingsStore } from '/@/renderer/store/settings.store';
import { QueueSong } from '/@/shared/types/domain-types';
import { Play, PlayerShuffle, PlayerStatus } from '/@/shared/types/types';

const song = (id: string) =>
    ({
        _serverId: 'srv',
        _uniqueId: id,
        duration: 200_000,
        id,
        itemType: 'song',
        name: id,
    }) as unknown as QueueSong;

const SONG_IDS = ['s0', 's1', 's2', 's3', 's4'];

// default order: s0 s1 s2 s3 s4
// shuffled idx:  [2, 0, 4, 1, 3] → playback order: s2 s0 s4 s1 s3
// player.index = 1 (position in shuffled) → current song = s0
const seedShuffledQueue = () => {
    usePlayerStoreBase.setState((s) => ({
        ...s,
        player: { ...s.player, index: 1, shuffle: PlayerShuffle.TRACK },
        queue: {
            ...s.queue,
            default: [...SONG_IDS],
            shuffled: [2, 0, 4, 1, 3],
            songs: Object.fromEntries(SONG_IDS.map((id) => [id, song(id)])),
        },
    }));
};

const seedDefaultQueue = (index: number) => {
    usePlayerStoreBase.setState((s) => ({
        ...s,
        player: { ...s.player, index, shuffle: PlayerShuffle.NONE },
        queue: {
            ...s.queue,
            default: [...SONG_IDS],
            shuffled: [],
            songs: Object.fromEntries(SONG_IDS.map((id) => [id, song(id)])),
        },
    }));
};

const state = () => usePlayerStoreBase.getState();
const playbackOrderIds = () => {
    const { queue } = state();
    return queue.shuffled.map((idx) => queue.default[idx]);
};
const setQueueInPlaybackOrder = (value: boolean) => {
    useSettingsStore.setState((s) => ({
        ...s,
        general: { ...s.general, queueInPlaybackOrder: value },
    }));
};

beforeEach(() => {
    setQueueInPlaybackOrder(false);
});

afterEach(() => {
    state().clearQueue();
    usePlayerStoreBase.setState((s) => ({
        ...s,
        player: { ...s.player, index: -1, shuffle: PlayerShuffle.NONE },
    }));
});

describe('clearSelected under shuffle', () => {
    it('keeps the current song current when removing a song after it', () => {
        seedShuffledQueue();

        state().clearSelected([song('s4')]);

        expect(state().getCurrentSong()?.id).toBe('s0');
        expect(playbackOrderIds()).toEqual(['s2', 's0', 's1', 's3']);
    });

    it('keeps the current song current when removing an already-played song', () => {
        seedShuffledQueue();

        state().clearSelected([song('s2')]);

        expect(state().getCurrentSong()?.id).toBe('s0');
        expect(playbackOrderIds()).toEqual(['s0', 's4', 's1', 's3']);
    });
});

describe('moveSelectedToTop/Bottom under shuffle', () => {
    it('moveSelectedToTop reorders display order without changing playback order', () => {
        seedShuffledQueue();

        state().moveSelectedToTop([song('s3')]);

        expect(state().queue.default).toEqual(['s3', 's0', 's1', 's2', 's4']);
        expect(playbackOrderIds()).toEqual(['s2', 's0', 's4', 's1', 's3']);
        expect(state().getCurrentSong()?.id).toBe('s0');
    });

    it('moveSelectedToBottom reorders display order without changing playback order', () => {
        seedShuffledQueue();

        state().moveSelectedToBottom([song('s1')]);

        expect(state().queue.default).toEqual(['s0', 's2', 's3', 's4', 's1']);
        expect(playbackOrderIds()).toEqual(['s2', 's0', 's4', 's1', 's3']);
        expect(state().getCurrentSong()?.id).toBe('s0');
    });
});

describe('moveSelectedToNext under shuffle', () => {
    it('moved songs play next in the shuffled order and follow the current song in default order', () => {
        seedShuffledQueue();

        state().moveSelectedToNext([song('s3')]);

        expect(state().getCurrentSong()?.id).toBe('s0');
        // current song s0 sits at player.index; the moved song must come right after
        const order = playbackOrderIds();
        expect(order[state().player.index]).toBe('s0');
        expect(order[state().player.index + 1]).toBe('s3');
        // default order: inserted after the current song's default position
        expect(state().queue.default).toEqual(['s0', 's3', 's1', 's2', 's4']);
    });
});

describe('moveSelectedTo (drag) under shuffle', () => {
    it('reorders the default order without changing playback order (default-order view)', () => {
        setQueueInPlaybackOrder(false);
        seedShuffledQueue();

        // drag s4 above s1 in the default-order view
        state().moveSelectedTo([song('s4')], 's1', 'top');

        expect(state().queue.default).toEqual(['s0', 's4', 's1', 's2', 's3']);
        expect(playbackOrderIds()).toEqual(['s2', 's0', 's4', 's1', 's3']);
        expect(state().getCurrentSong()?.id).toBe('s0');
    });

    it('reorders the shuffled order without changing default order (playback-order view)', () => {
        setQueueInPlaybackOrder(true);
        seedShuffledQueue();

        // visible playback order is s2 s0 s4 s1 s3; drag s3 above s4
        state().moveSelectedTo([song('s3')], 's4', 'top');

        expect(playbackOrderIds()).toEqual(['s2', 's0', 's3', 's4', 's1']);
        expect(state().queue.default).toEqual(['s0', 's1', 's2', 's3', 's4']);
        expect(state().getCurrentSong()?.id).toBe('s0');
    });
});

describe('moveSelectedTo with explicit default coordinate space (peer-sync wire contract)', () => {
    it('reorders the default order even when the playback-order view is active', () => {
        // A remote queueReorder operates on DEFAULT-order indices regardless
        // of how the target's local queue happens to be displayed.
        setQueueInPlaybackOrder(true);
        seedShuffledQueue();

        state().moveSelectedTo([song('s4')], 's1', 'top', false, 'default');

        expect(state().queue.default).toEqual(['s0', 's4', 's1', 's2', 's3']);
        expect(playbackOrderIds()).toEqual(['s2', 's0', 's4', 's1', 's3']);
        expect(state().getCurrentSong()?.id).toBe('s0');
    });
});

describe('reorder without shuffle (regression guard)', () => {
    it('moveSelectedToNext inserts after the current song and keeps it current', () => {
        seedDefaultQueue(1);

        state().moveSelectedToNext([song('s4')]);

        expect(state().queue.default).toEqual(['s0', 's1', 's4', 's2', 's3']);
        expect(state().getCurrentSong()?.id).toBe('s1');
        expect(state().player.index).toBe(1);
    });

    it('moveSelectedToTop keeps the current song current', () => {
        seedDefaultQueue(2);

        state().moveSelectedToTop([song('s4')]);

        expect(state().queue.default).toEqual(['s4', 's0', 's1', 's2', 's3']);
        expect(state().getCurrentSong()?.id).toBe('s2');
    });
});

// The queue table renders the play order (the default settings), so every edit has to land where
// it shows, and Up Next membership follows that order.
describe('edits in the playback-order view', () => {
    const ids = ['s0', 's1', 's2', 's3', 'u1', 'u2', 'u3'];

    // visible order: s2* u1 u2 u3 s0 s3 s1, Up Next: u1 u2 u3
    beforeEach(() => {
        setQueueInPlaybackOrder(true);
        usePlayerStoreBase.setState((s) => ({
            ...s,
            player: { ...s.player, index: 0, shuffle: PlayerShuffle.TRACK },
            queue: {
                default: [...ids],
                priority: ['u1', 'u2', 'u3'],
                shuffled: [2, 4, 5, 6, 0, 3, 1],
                songs: Object.fromEntries(ids.map((id) => [id, song(id)])),
            },
        }));
    });

    const order = () => playbackOrderIds().join(' ');
    const upNext = () => state().queue.priority.join(' ');

    it.each([
        ['u3', 'u1', 'top', 's2 u3 u1 u2 s0 s3 s1', 'u3 u1 u2'],
        ['u1', 's3', 'bottom', 's2 u2 u3 s0 s3 u1 s1', 'u2 u3'],
        ['s1', 'u1', 'bottom', 's2 u1 s1 u2 u3 s0 s3', 'u1 s1 u2 u3'],
    ] as const)('drags %s to the %s row (%s edge)', (moved, target, edge, visible, priority) => {
        state().moveSelectedTo([song(moved)], target, edge);

        expect(order()).toBe(visible);
        expect(upNext()).toBe(priority);
        expect(state().getCurrentSong()?.id).toBe('s2');
    });

    it('keeps a selection in place when it is dropped on one of its own rows', () => {
        state().moveSelectedTo([song('s0'), song('s3')], 's3', 'bottom');
        expect(order()).toBe('s2 u1 u2 u3 s0 s3 s1');
    });

    it('moves songs to the visible top and bottom', () => {
        state().moveSelectedToTop([song('s3')]);
        expect(order()).toBe('s3 s2 u1 u2 u3 s0 s1');

        state().moveSelectedToBottom([song('u1')]);
        expect(order()).toBe('s3 s2 u2 u3 s0 s1 u1');
        expect(upNext()).toBe('u2 u3');
        expect(state().getCurrentSong()?.id).toBe('s2');
    });

    it('inserts dropped songs at the target row without reshuffling the rest', () => {
        state().addToQueueByUniqueId([song('n'), song('m')], 's3', 'top');

        const { queue } = state();
        const names = queue.shuffled.map((i) => queue.songs[queue.default[i]].id);
        expect(names.join(' ')).toBe('s2 u1 u2 u3 s0 n m s3 s1');
        expect(upNext()).toBe('u1 u2 u3');
        expect(state().getCurrentSong()?.id).toBe('s2');
    });

    it('moves to the bottom of the default order for a peer command', () => {
        state().moveSelectedToBottom([song('s0')], 'default');

        expect(state().queue.default.at(-1)).toBe('s0');
        expect(order()).toBe('s2 u1 u2 u3 s0 s3 s1');
    });

    it('finds the Up Next boundary in the order of the given space', () => {
        expect(isUpNextQueueBoundaryDrop('s2', 'bottom')).toBe(true);
        // Below Up Next on screen, but above it in the default order
        expect(isUpNextQueueBoundaryDrop('s3', 'bottom')).toBe(false);
        expect(isUpNextQueueBoundaryDrop('s3', 'bottom', 'default')).toBe(true);
    });
});

describe('removing the current song', () => {
    const setStatus = (status: PlayerStatus) =>
        usePlayerStoreBase.setState((s) => ({ ...s, player: { ...s.player, status } }));
    const onPlay = vi.fn();

    beforeEach(() => {
        onPlay.mockClear();
        eventEmitter.on('PLAYER_PLAY', onPlay);
    });
    afterEach(() => {
        eventEmitter.off('PLAYER_PLAY', onPlay);
    });

    it('continues with the next song', () => {
        seedDefaultQueue(2);
        setStatus(PlayerStatus.PLAYING);

        state().clearSelected([song('s0'), song('s2')]);

        expect(state().getCurrentSong()?.id).toBe('s3');
        expect(onPlay).toHaveBeenCalledWith({ id: 's3', index: 1 });
    });

    it('continues with the next song of the play order under shuffle', () => {
        seedShuffledQueue();

        state().clearSelected([song('s0')]);

        expect(state().getCurrentSong()?.id).toBe('s4');
    });

    it('goes to the new last song when it was the last one', () => {
        seedDefaultQueue(4);
        state().clearSelected([song('s4')]);
        expect(state().getCurrentSong()?.id).toBe('s3');
    });

    it('does not start playing when paused, and play then loads the new song', () => {
        seedDefaultQueue(2);
        setStatus(PlayerStatus.PAUSED);

        state().clearSelected([song('s2')]);
        expect(onPlay).not.toHaveBeenCalled();

        state().mediaTogglePlayPause();
        expect(onPlay).toHaveBeenCalledWith({ id: 's3', index: 2 });
    });

    it('leaves no current song when the queue becomes empty', () => {
        seedDefaultQueue(1);
        state().clearSelected(SONG_IDS.map(song));
        expect(state().player.index).toBe(-1);
    });
});

describe('queue without a current song', () => {
    beforeEach(() => {
        state().clearQueue();
        usePlayerStoreBase.setState((s) => ({
            ...s,
            player: { ...s.player, status: PlayerStatus.PAUSED },
        }));
    });

    it.each([Play.LAST, Play.NEXT])('makes the first added song current (%s)', (type) => {
        state().addToQueueByType([song('a'), song('b')], type);

        expect(state().getCurrentSong()?.id).toBe('a');
        expect(state().player.status).not.toBe(PlayerStatus.PLAYING);
    });

    it.each<[string, () => unknown]>([
        ['next', () => state().mediaNext(false)],
        ['previous', () => state().mediaPrevious(false)],
        ['previous album', () => state().mediaPrevious(true)],
        // The queue was cleared while its song was ending
        ['song end', () => state().mediaAutoNext()],
    ])('has no position after %s, so songs added later still play', (_name, skip) => {
        usePlayerStoreBase.setState((s) => ({
            ...s,
            player: { ...s.player, shuffle: PlayerShuffle.TRACK },
        }));
        skip();
        skip();

        expect(state().player.index).toBe(-1);
        expect(state().player.status).not.toBe(PlayerStatus.PLAYING);

        state().addToQueueByType([song('a'), song('b'), song('c')], Play.NEXT);
        expect(state().getCurrentSong()).toBeDefined();
        expect(state().player.status).toBe(PlayerStatus.STOPPED);
        const { default: ids, songs } = state().queue;
        expect(ids.map((id) => songs[id].id)).toEqual(['a', 'b', 'c']);
        expect(playbackOrderIds().sort()).toEqual([...ids].sort());
    });
});

describe('queue songs', () => {
    it('drops the songs of a replaced queue but keeps Up Next', () => {
        seedDefaultQueue(0);
        state().addToQueueByType([song('up')], Play.NEXT);

        state().addToQueueByType([song('a'), song('b')], Play.NOW);

        const names = Object.values(state().queue.songs).map((s) => s.id);
        expect(names.sort()).toEqual(['a', 'b', 'up']);
    });

    it('only replaces the songs that change', () => {
        seedDefaultQueue(0);
        const before = state().queue;

        updateQueueFavorites(['s1'], true);
        incrementQueuePlayCount(['s1']);
        const after = state().queue;
        expect(after.songs.s1).toMatchObject({ playCount: 1, userFavorite: true });
        expect(after.songs.s2).toBe(before.songs.s2);

        updateQueueFavorites(['s1', 'unknown'], true);
        expect(state().queue).toBe(after);
    });
});
