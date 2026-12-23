import type { Song } from '/@/shared/types/domain-types';

// src/renderer/features/jellyfin-remote-target/hooks/use-active-player-source.tsx
import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import {
    interpolatePositionMs,
    jellyfinToPlayerRepeat,
    jellyfinToPlayerShuffle,
} from '/@/renderer/features/jellyfin-remote-target/controller/remote-play';
import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';
import {
    usePlayerMuted,
    usePlayerRepeat,
    usePlayerShuffle,
    usePlayerSong,
    usePlayerStatus,
    usePlayerVolume,
} from '/@/renderer/store/player.store';
import { PlayerRepeat, PlayerShuffle, PlayerStatus } from '/@/shared/types/types';

export interface ActivePlayerSource {
    capabilities: string[]; // empty in local mode
    deviceName: null | string; // null in local mode
    isMuted: boolean;
    isPaused: boolean;
    mode: PlayerSourceMode;
    nowPlayingItem: null | Song;
    positionMs: number;
    queue: null | Song[]; // null = use local queue store
    queueIndex: number; // -1 if unknown
    volume: number;
}

export type PlayerSourceMode = 'local' | 'remote';

export const useActivePlayerSource = (): ActivePlayerSource => {
    // Subscribe to the specific mirrored leaves this hook surfaces (via a
    // shallow-equality selection) rather than the whole `mirrored` object.
    // applyMirrorFromServer only re-spreads `playState` and the outer object,
    // so leaf references (capabilities/nowPlayingItem/queue) stay stable
    // across polls that don't touch them — the shallow compare then holds and
    // the memo below doesn't invalidate every ~3s tick.
    // `positionMs` is deliberately NOT in this shallow selection. It advances
    // every ~3s /Sessions poll (and every interpolation tick the controller
    // mirrors), which would churn this object's identity — and therefore the
    // memo below, and every PlayerbarSlider / VolumeButton / waveform consumer
    // of useActivePlayerSource — on every position update. Consumers that need
    // the live position read it from useRemoteInterpolatedPositionMs instead,
    // so the source object stays stable across position-only polls and only
    // re-emits when an actually-surfaced leaf (queue, song, volume, paused…)
    // changes. The returned `positionMs` is pinned to 0 in both modes.
    const remote = useRemoteTargetStore(
        useShallow((s) => ({
            capabilities: s.mirrored.capabilities,
            deviceName: s.targetDeviceName,
            isMuted: s.mirrored.playState.isMuted,
            isPaused: s.mirrored.playState.isPaused,
            isRemote: s.targetDeviceId !== null,
            nowPlayingItem: s.mirrored.nowPlayingItem,
            queue: s.mirrored.queue,
            queueIndex: s.mirrored.queueIndex,
            volume: s.mirrored.playState.volume,
        })),
    );
    const localMuted = usePlayerMuted();
    const localSong = usePlayerSong();
    const localStatus = usePlayerStatus();
    const localVolume = usePlayerVolume();

    return useMemo<ActivePlayerSource>(() => {
        if (remote.isRemote) {
            return {
                capabilities: remote.capabilities,
                deviceName: remote.deviceName,
                isMuted: remote.isMuted,
                isPaused: remote.isPaused,
                mode: 'remote',
                nowPlayingItem: remote.nowPlayingItem,
                // Live position is read via useRemoteInterpolatedPositionMs by
                // the leaves that need it; pinned to 0 here so position-only
                // polls don't invalidate this memo. See the selection comment.
                positionMs: 0,
                queue: remote.queue,
                queueIndex: remote.queueIndex,
                volume: remote.volume,
            };
        }
        return {
            capabilities: [],
            deviceName: null,
            isMuted: localMuted,
            isPaused: localStatus !== PlayerStatus.PLAYING,
            mode: 'local',
            nowPlayingItem: (localSong as null | Song) ?? null,
            positionMs: 0, // playerbar reads local position via its own slider hook
            queue: null, // null = use existing local queue selectors
            queueIndex: -1,
            volume: localVolume,
        };
    }, [remote, localMuted, localSong, localStatus, localVolume]);
};

/**
 * Playstate transport commands. These travel over POST /Sessions/{id}/Playing/*
 * and are available on ANY session that accepts media control — they are NOT
 * listed in a session's `SupportedCommands` (that list only enumerates
 * GeneralCommand types like SetVolume/SetRepeatMode). Gating these on
 * SupportedCommands wrongly greys out play/pause/next/prev/seek for every
 * remote target, so they're always enabled in remote mode.
 */
const PLAYSTATE_TRANSPORT = new Set([
    'FastForward',
    'NextTrack',
    'PlayPause',
    'PreviousTrack',
    'Rewind',
    'Seek',
    'Stop',
]);

/**
 * Whether a given transport capability is available on the active player.
 * Local mode: everything is enabled. Remote mode: Playstate transport is
 * always available; GeneralCommand-backed controls (SetVolume, Mute,
 * SetRepeatMode, SetShuffleQueue, …) are gated on the target's advertised
 * `SupportedCommands`.
 *
 * Subscribes to a primitive only — the boolean answer itself — so this is
 * cheap to call from every transport button.
 */
export const useTransportEnabled = (capability: string): boolean => {
    return useRemoteTargetStore((s) => {
        if (s.targetDeviceId === null) return true;
        if (PLAYSTATE_TRANSPORT.has(capability)) return true;
        return s.mirrored.capabilities.includes(capability);
    });
};

/**
 * Just the now-playing track of the active source — local song when no
 * remote target is set, the mirrored remote song otherwise. Subscribes only
 * to the relevant slice so consumers don't re-render on every position
 * tick or volume change.
 */
export const useActiveNowPlayingItem = (): null | Song => {
    const localSong = usePlayerSong();
    const remoteSong = useRemoteTargetStore((s) =>
        s.targetDeviceId === null ? null : s.mirrored.nowPlayingItem,
    );
    const isRemote = useRemoteTargetStore((s) => s.targetDeviceId !== null);
    return isRemote ? remoteSong : ((localSong as null | Song) ?? null);
};

/**
 * Resolve the target's actual next track from a mirror snapshot. (BUG 1)
 *
 * Preference order:
 *   1. `nextItemId` — the id the TARGET itself reports it will play next
 *      (resolved on the target against its shuffle map + repeat mode, carried
 *      over the MQTT lane as `nxt`). Looked up in the mirrored queue so we
 *      return a hydrated Song when one is available; falls back to a bare
 *      `{ id }` shape when the id isn't (yet) in the mirrored queue so a
 *      consumer can still load its cover by id.
 *   2. Default-order `queue[queueIndex + 1]` — the pre-BUG-1 behaviour. Only
 *      correct when the target isn't shuffling, which is exactly why (1) wins
 *      when present, but it's the right fallback for the Jellyfin lane and
 *      older publishers that don't carry `nextItemId`.
 *
 * Returns null when neither resolves (end of queue, unknown queue).
 *
 * Pure + exported so the gating rules get direct unit coverage without
 * rendering the dependency-heavy album-art component.
 */
export const resolveRemoteNextItem = (mirrored: {
    nextItemId: null | string;
    queue: Song[];
    queueIndex: number;
}): null | Song => {
    const { nextItemId, queue, queueIndex } = mirrored;
    if (nextItemId) {
        const found = queue.find((s) => s?.id === nextItemId);
        if (found) return found;
        // Known next id but not in the mirrored queue yet — hand back a minimal
        // id-only shape so the cover resolver can still fetch art by id.
        return { id: nextItemId } as Song;
    }
    if (queueIndex >= 0 && queueIndex + 1 < queue.length) {
        return queue[queueIndex + 1] ?? null;
    }
    return null;
};

/**
 * Reorder a mirrored remote queue into the shuffle-correct DISPLAY order for
 * the "up next" / queue panel. (shuffle up-next bug)
 *
 * The wire deliberately ships `queue` (`qIds`) in DEFAULT order so a controller
 * tap maps to the right receiver index (T8). But slicing that default order at
 * `queueIndex + 1` shows the WRONG upcoming songs once the target is shuffling.
 * `upcomingItemIds` carries the target's TRUE upcoming playback sequence, so we
 * render:
 *
 *   [ current track,
 *     ...upcoming songs resolved from the queue by id (true playback order),
 *     ...the remaining queue items not yet shown, in default order ]
 *
 * The leftover default-order tail keeps the WHOLE queue reachable/scrollable
 * while the IMMEDIATE up-next rows are truthful. Songs are looked up in the
 * mirrored (hydrated) queue by id so rows carry real metadata; an upcoming id
 * not (yet) in the queue is dropped (the queue hydrate path fills it on a later
 * tick). Each returned row is the same Song object reference from `queue`, so
 * downstream `_uniqueId` synthesis stays stable.
 *
 * Falls back to the unmodified default-order `queue` when `upcomingItemIds` is
 * empty (Jellyfin lane, older publishers, or shuffle off where default order is
 * already correct). Pure + exported for direct unit coverage.
 */
export const buildRemoteQueueView = (mirrored: {
    queue: Song[];
    queueIndex: number;
    upcomingItemIds: string[];
}): Song[] => {
    const { queue, queueIndex, upcomingItemIds } = mirrored;
    if (!Array.isArray(queue) || queue.length === 0) return [];
    if (!Array.isArray(upcomingItemIds) || upcomingItemIds.length === 0) {
        return queue;
    }

    // Index the queue by id (first occurrence wins) so we can resolve upcoming
    // ids to their hydrated Song objects.
    const byId = new Map<string, Song>();
    for (const song of queue) {
        if (song?.id && !byId.has(song.id)) byId.set(song.id, song);
    }

    const out: Song[] = [];
    const usedQueueIndices = new Set<number>();

    // 1. Current track at the top (when the index is known and in range).
    if (queueIndex >= 0 && queueIndex < queue.length) {
        out.push(queue[queueIndex]);
        usedQueueIndices.add(queueIndex);
    }

    // 2. The true upcoming sequence, resolved by id. Skip ids missing from the
    //    queue and ids already emitted (e.g. the current track under repeat-one
    //    edge cases) so the same song never shows twice.
    const usedIds = new Set<string>(out.map((s) => s.id));
    for (const id of upcomingItemIds) {
        if (usedIds.has(id)) continue;
        const song = byId.get(id);
        if (!song) continue;
        out.push(song);
        usedIds.add(id);
    }

    // 3. Everything else in default order, so the whole queue stays reachable.
    for (let i = 0; i < queue.length; i += 1) {
        if (usedQueueIndices.has(i)) continue;
        const song = queue[i];
        if (song?.id && usedIds.has(song.id)) continue;
        out.push(song);
        if (song?.id) usedIds.add(song.id);
    }

    return out;
};

/** Table key for row `index` of the remote queue view; the index tells duplicate tracks apart. */
export const remoteRowId = (songId: string, index: number): string => `remote:${songId}:${index}`;

/**
 * Position in the mirrored queue of a clicked row: a `remoteRowId`, a queue
 * `_uniqueId` or a plain song id. -1 when the queue doesn't hold it. The row's
 * own index wins when that slot has the same song, so the right copy of a
 * duplicated track is picked.
 */
export const findRemoteQueueIndex = (queue: Song[], id: string): number => {
    const [, songId, row] = /^remote:(.*):(\d+)$/.exec(id) ?? [];
    if (songId !== undefined && queue[Number(row)]?.id === songId) return Number(row);
    return queue.findIndex(
        (s) => (s as { _uniqueId?: string })._uniqueId === id || s.id === (songId ?? id),
    );
};

/**
 * The track the active REMOTE target will play next — null in local mode (the
 * local player exposes its own next via `usePlayerData().nextSong`, which is
 * already shuffle-aware locally). Subscribes only to the queue/index/nextItemId
 * slices so it doesn't churn on position ticks. (BUG 1 / BUG 3)
 */
export const useActiveNextItem = (): null | Song => {
    const isRemote = useRemoteTargetStore((s) => s.targetDeviceId !== null);
    const nextItem = useRemoteTargetStore(
        useShallow((s) =>
            s.targetDeviceId === null
                ? null
                : resolveRemoteNextItem({
                      nextItemId: s.mirrored.nextItemId,
                      queue: s.mirrored.queue,
                      queueIndex: s.mirrored.queueIndex,
                  }),
        ),
    );
    return isRemote ? nextItem : null;
};

/**
 * Whether a skip in each direction can do something on the active remote
 * target. `hasNext` prefers the target-reported next id. When the mirror can't
 * tell (queueIndex unknown / -1) the side stays open: the target enforces the
 * real boundary, so a skip just no-ops there. Both false in local mode.
 */
export const useRemoteQueueBounds = (): { hasNext: boolean; hasPrevious: boolean } =>
    useRemoteTargetStore(
        useShallow((s) => {
            if (s.targetDeviceId === null) return { hasNext: false, hasPrevious: false };
            const { nextItemId, queue, queueIndex } = s.mirrored;
            return {
                hasNext: Boolean(nextItemId) || queueIndex < 0 || queueIndex + 1 < queue.length,
                hasPrevious: queueIndex !== 0,
            };
        }),
    );

/**
 * Combined pause state for the active source. In remote mode, mirrors the
 * remote device's PlayState.IsPaused; in local mode, derives from the local
 * player status. Primitive boolean — components only re-render on flip.
 */
export const useActiveIsPaused = (): boolean => {
    const localStatus = usePlayerStatus();
    const remoteIsPaused = useRemoteTargetStore((s) =>
        s.targetDeviceId === null ? false : s.mirrored.playState.isPaused,
    );
    const isRemote = useRemoteTargetStore((s) => s.targetDeviceId !== null);
    return isRemote ? remoteIsPaused : localStatus !== PlayerStatus.PLAYING;
};

/**
 * Minimum interval between React state writes from the rAF interpolation
 * loop. ~20fps (50ms) is smooth enough for a seek bar whose minimum visible
 * step is one second, while cutting the per-frame setState pressure (and the
 * downstream reconciliation of every position consumer) by ~3x versus the
 * native ~60Hz rAF cadence.
 */
const POSITION_EMIT_INTERVAL_MS = 50;

/**
 * Remote playback position in ms, interpolated at animation framerate so the
 * seek bar advances smoothly between the 3s /Sessions polls — but the React
 * state write is throttled to ~20fps (see POSITION_EMIT_INTERVAL_MS) so the
 * consuming subtrees don't reconcile on every animation frame. Returns 0 when
 * no remote target is active.
 */
export const useRemoteInterpolatedPositionMs = (): number => {
    const isRemote = useRemoteTargetStore((s) => s.targetDeviceId !== null);
    const playState = useRemoteTargetStore((s) => s.mirrored.playState);
    const durationMs = useRemoteTargetStore((s) => s.mirrored.nowPlayingItem?.duration);
    const [posMs, setPosMs] = useState(0);
    const frame = useRef<null | number>(null);
    const lastEmit = useRef(0);
    const lastValue = useRef<null | number>(null);

    useEffect(() => {
        if (!isRemote) {
            setPosMs(0);
            lastEmit.current = 0;
            lastValue.current = null;
            return;
        }
        const emit = (now: number, force: boolean) => {
            const next = interpolatePositionMs(playState, now, durationMs ?? undefined);
            // Gate to ~20fps AND to a changed integer ms so sub-pixel no-op
            // updates don't re-render the (heavy) position subtrees. `force`
            // bypasses the throttle for the immediate first paint after a
            // mirror change so the readout never lags a frame behind a seek.
            const rounded = Math.round(next);
            if (
                force ||
                (now - lastEmit.current >= POSITION_EMIT_INTERVAL_MS &&
                    rounded !== lastValue.current)
            ) {
                lastEmit.current = now;
                lastValue.current = rounded;
                setPosMs(next);
            }
        };
        const tick = () => {
            emit(Date.now(), false);
            if (!playState.isPaused) {
                frame.current = requestAnimationFrame(tick);
            }
        };
        // First paint after a mirror change is forced so a pause/seek snaps
        // immediately; subsequent frames are throttled.
        emit(Date.now(), true);
        if (!playState.isPaused) {
            frame.current = requestAnimationFrame(tick);
        }
        return () => {
            if (frame.current !== null) cancelAnimationFrame(frame.current);
            frame.current = null;
        };
    }, [isRemote, playState, durationMs]);

    return posMs;
};

/**
 * Repeat mode of the active source — the remote device's mirrored RepeatMode
 * when a Connect target is active, else the local player's. Primitive enum so
 * the repeat button only re-renders on change.
 */
export const useActiveRepeat = (): PlayerRepeat => {
    const localRepeat = usePlayerRepeat();
    const isRemote = useRemoteTargetStore((s) => s.targetDeviceId !== null);
    const remoteRepeat = useRemoteTargetStore((s) => s.mirrored.playState.repeatMode);
    return isRemote ? jellyfinToPlayerRepeat(remoteRepeat) : localRepeat;
};

/**
 * Shuffle state of the active source — the remote device's mirrored
 * PlaybackOrder when a Connect target is active, else the local player's.
 */
export const useActiveShuffle = (): PlayerShuffle => {
    const localShuffle = usePlayerShuffle();
    const isRemote = useRemoteTargetStore((s) => s.targetDeviceId !== null);
    const remoteShuffle = useRemoteTargetStore((s) => s.mirrored.playState.shuffle);
    return isRemote ? jellyfinToPlayerShuffle(remoteShuffle) : localShuffle;
};
