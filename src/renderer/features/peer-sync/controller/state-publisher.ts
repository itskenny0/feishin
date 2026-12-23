/**
 * Outbound state publisher (D1 / SEV-2).
 *
 * The receiver side of the MQTT lane (peer-state-mirror) was fully wired —
 * gates, RTT offset, stub queue — but nothing ever PUBLISHED a `state` frame,
 * so the entire mirror path was dead in production. This module closes that
 * gap: it subscribes the local player store (+ the timestamp store for the
 * sub-second playhead) and emits a retained `state` frame so any peer that has
 * picked THIS instance as its Connect target can mirror our playback.
 *
 * Design:
 *   - One subscription per process; `startStatePublisher` is idempotent.
 *   - Throttled to PUBLISH_THROTTLE_MS (~2 Hz) for high-frequency churn
 *     (position ticks), with an immediate EDGE publish on the things a human
 *     notices instantly: track change, pause/resume, shuffle/repeat/mute, and
 *     a discrete seek. The throttle is leading+trailing so the final value of a
 *     burst always lands.
 *   - Gated on `isSyncEnabled()` AND a live broker connection. When sync is off
 *     or we're disconnected we publish nothing (the retained frame we last
 *     pushed is cleared by stopPeerClient's teardown).
 *   - The loop guard is consulted INSIDE `publishOwnState`: when we're in the
 *     middle of applying an inbound command the publish is suppressed so an
 *     inbound pause→our-state-echo→their-re-apply ping-pong can't form.
 *
 * Index-space contract (SEV-3): `qIds` and `qIdx` are emitted in DEFAULT
 * (non-shuffle) queue order — the same order `getQueueOrder().items` returns
 * and the same order the receiver's `mediaPlayByIndex` / queue verbs interpret.
 * The now-playing item's index is resolved by `_uniqueId` against that default
 * order, so a target with shuffle ON still publishes a default-order qIdx that
 * the controller can mirror and act on without a shuffled-vs-visible mismatch.
 */
import {
    isPeerClientConnected,
    publishOwnState,
} from '/@/renderer/features/peer-sync/controller/peer-client';
import { INBOUND_APPLY_WINDOW_MS } from '/@/renderer/features/peer-sync/controller/peer-loop-guard';
import { isSyncEnabled } from '/@/renderer/features/peer-sync/controller/transport-selector';
import { buildState, jellyfinToPeerRepeat } from '/@/renderer/features/peer-sync/protocol/builders';
import { PeerRepeatMode, PeerTrack } from '/@/renderer/features/peer-sync/types';
import { usePlayerStoreBase } from '/@/renderer/store/player.store';
import { useTimestampStoreBase } from '/@/renderer/store/timestamp.store';
import { QueueSong } from '/@/shared/types/domain-types';
import { PlayerRepeat, PlayerShuffle, PlayerStatus } from '/@/shared/types/types';

const log = (...args: unknown[]) => console.info('[peer-sync]', ...args);

/** Minimum gap between throttled (position-driven) publishes — ~2 Hz. */
export const PUBLISH_THROTTLE_MS = 500;
/** Cap the queue id list we put on the wire. Matches the builder's own cap. */
const MAX_QUEUE_IDS = 200;
/** How many upcoming (shuffle-correct) track ids to ship in `nxts`. Matches the
 *  builder's MAX_PEER_NEXT_IDS cap; the controller only renders a handful of
 *  "up next" rows before the user scrolls into the default-order tail. */
const MAX_NEXT_IDS = 64;

/**
 * Derive the target's TRUE upcoming playback sequence — the song ids it will
 * actually play next, in order, shuffle + repeat aware. This is the list the
 * controller renders as "up next" so a shuffling target's queue panel shows the
 * right songs instead of the default-order neighbours of the current track.
 *
 * Pure and exported for direct unit coverage. Walks the SAME structures the
 * engine's `getPlayerData().nextSong` derivation uses:
 *   - `playerIndex` is the current PLAYBACK position (shuffled index when
 *     shuffle is on, default index otherwise);
 *   - `shuffled` maps a playback position → an index into `defaultIds`;
 *   - `defaultIds[i]` is the `_uniqueId` of the i-th default-order item;
 *   - `songIdByUniqueId` resolves a `_uniqueId` to the wire SONG id.
 *
 * Repeat semantics mirror the engine:
 *   - `'one'` → the target replays the current track, so there is no distinct
 *     "next" sequence; return [] (the controller keeps showing the current).
 *   - `'all'` → wrap past the end back to the front (stopping before we loop
 *     onto the current item or exceed the cap).
 *   - `'off'` → stop at the end of the queue.
 *
 * The first element is guaranteed to equal `getPlayerData().nextSong?.id`
 * (same mapping), so `nxts[0]` and `nxt` stay consistent.
 */
export const deriveUpcomingTrackIds = (args: {
    defaultIds: string[];
    limit?: number;
    playerIndex: number;
    repeat: PlayerRepeat;
    shuffled: number[];
    shuffleOn: boolean;
    songIdByUniqueId: (uniqueId: string) => string | undefined;
}): string[] => {
    const { defaultIds, playerIndex, repeat, shuffled, shuffleOn, songIdByUniqueId } = args;
    const limit = Math.max(0, args.limit ?? MAX_NEXT_IDS);
    if (limit === 0) return [];
    // Repeat-one replays the current track — no forward sequence to show.
    if (repeat === PlayerRepeat.ONE) return [];

    // Playback-order length: the shuffled array when shuffling, else the
    // default-order length.
    const playbackLength = shuffleOn ? shuffled.length : defaultIds.length;
    if (playbackLength <= 0) return [];

    const out: string[] = [];
    // Walk forward through PLAYBACK positions. Cap the loop at playbackLength so
    // a repeat=all wrap can't spin forever; we never want to show the same item
    // twice, so we also stop once we'd loop back onto the starting position.
    for (let step = 1; step <= playbackLength && out.length < limit; step += 1) {
        let playbackPos = playerIndex + step;
        if (playbackPos >= playbackLength) {
            if (repeat !== PlayerRepeat.ALL) break; // end of queue, no wrap
            playbackPos = playbackPos % playbackLength;
            // Wrapped all the way back onto the current item — stop.
            if (
                playbackPos ===
                ((playerIndex % playbackLength) + playbackLength) % playbackLength
            ) {
                break;
            }
        }
        // Map the playback position to a default-order index, then to a uniqueId.
        const defaultIdx = shuffleOn ? shuffled[playbackPos] : playbackPos;
        const uniqueId = defaultIds[defaultIdx];
        if (uniqueId === undefined) continue;
        const songId = songIdByUniqueId(uniqueId);
        if (songId) out.push(songId);
    }
    return out;
};

/** Map the store's PlayerRepeat enum to the compact wire enum. */
const repeatToWire = (repeat: PlayerRepeat): PeerRepeatMode => {
    if (repeat === PlayerRepeat.ALL) return jellyfinToPeerRepeat('RepeatAll');
    if (repeat === PlayerRepeat.ONE) return jellyfinToPeerRepeat('RepeatOne');
    return jellyfinToPeerRepeat('RepeatNone');
};

const toPeerTrack = (song: QueueSong | undefined): null | PeerTrack => {
    if (!song) return null;
    return {
        album: song.album ?? null,
        art: song.imageUrl ?? null,
        artist: song.artistName ?? song.albumArtists?.[0]?.name ?? null,
        id: song.id,
        title: song.name ?? null,
    };
};

/**
 * A flat, comparable snapshot of the fields that drive an EDGE publish. Used to
 * detect "something a human notices changed" between store mutations so we can
 * publish immediately instead of waiting for the throttle window.
 */
interface EdgeSnapshot {
    isMuted: boolean;
    isPaused: boolean;
    repeat: PlayerRepeat;
    shuffle: PlayerShuffle;
    speed: number;
    trackId: null | string;
    volume: number;
}

const snapshotEdge = (): EdgeSnapshot => {
    const state = usePlayerStoreBase.getState();
    const song = state.getCurrentSong();
    return {
        isMuted: state.player.muted,
        isPaused: state.player.status !== PlayerStatus.PLAYING,
        repeat: state.player.repeat,
        shuffle: state.player.shuffle,
        speed: state.player.speed,
        trackId: song?.id ?? null,
        volume: state.player.volume,
    };
};

const edgesDiffer = (a: EdgeSnapshot, b: EdgeSnapshot): boolean =>
    a.trackId !== b.trackId ||
    a.isPaused !== b.isPaused ||
    a.isMuted !== b.isMuted ||
    a.shuffle !== b.shuffle ||
    a.repeat !== b.repeat ||
    a.volume !== b.volume ||
    a.speed !== b.speed;

/**
 * Build a `PeerState` from the current player + queue. Position is read from
 * the timestamp store (seconds) and converted to ms for the wire. Queue ids /
 * index are emitted in DEFAULT order (SEV-3).
 */
const buildCurrentState = () => {
    const state = usePlayerStoreBase.getState();
    const song = state.getCurrentSong();
    const positionSec = useTimestampStoreBase.getState().timestamp;

    // Default-order queue (shuffle-agnostic) — the index space the receiver's
    // playIndex / queue verbs operate in.
    const order = state.getQueueOrder().items;
    const qIds = order.slice(0, MAX_QUEUE_IDS).map((s) => s.id);
    // Resolve the now-playing item's position in default order by _uniqueId so
    // shuffle ON doesn't ship a shuffled position.
    const qIdx = song ? order.findIndex((s) => s._uniqueId === song._uniqueId) : -1;

    // BUG 1: the controller can't derive the ACTUAL next track from `qIds`
    // (default order) when the target has shuffle on — `qIds[qIdx + 1]` is the
    // wrong song. Resolve the real next track here through the SAME
    // shuffle-aware + repeat-aware path the engine uses (`getPlayerData`), and
    // ship its id as `nxt`. `null` means "no next track" (end of queue, repeat
    // off); `undefined` is reserved for "publisher couldn't compute it" and is
    // never produced here. Only emit it when we actually have a current track —
    // an empty queue has no meaningful next.
    const nxt = song ? (state.getPlayerData().nextSong?.id ?? null) : undefined;

    // BUG (shuffle up-next): the controller can't reconstruct the target's TRUE
    // upcoming SEQUENCE from `qIds` (default order) when shuffle is on — slicing
    // at `qIdx + 1` shows the wrong songs. Derive the real upcoming ids here from
    // the SAME structures the engine uses (player.index over queue.shuffled), so
    // the controller's queue panel mirrors what the target will actually play.
    // Only emit when there's a current track; the codec/builder cap + filter the
    // list, and an empty result is omitted from the wire (consumers fall back to
    // the default-order slice).
    const shuffleOn = state.player.shuffle === PlayerShuffle.TRACK;
    const nxts = song
        ? deriveUpcomingTrackIds({
              defaultIds: state.queue.default,
              limit: MAX_NEXT_IDS,
              playerIndex: state.player.index,
              repeat: state.player.repeat,
              shuffled: state.queue.shuffled,
              shuffleOn,
              songIdByUniqueId: (uniqueId) => state.queue.songs[uniqueId]?.id,
          })
        : undefined;

    return buildState({
        // `song.duration` is ALREADY milliseconds for every server (the
        // jellyfin/navidrome/subsonic normalizers all yield ms), so it must NOT
        // be scaled again — it's the same unit as `pos` (positionSec * 1000) and
        // the wire `dur` contract (PeerState.dur is ms). Scaling it produced a
        // ms×1000 duration the controller rendered as ~2:04:06:24.
        dur: song?.duration ?? 0,
        mut: state.player.muted,
        nxt,
        nxts,
        paused: state.player.status !== PlayerStatus.PLAYING,
        pos: Math.max(0, Math.round(positionSec * 1000)),
        qIds: qIds.length > 0 ? qIds : undefined,
        qIdx: qIds.length > 0 ? qIdx : undefined,
        rate: state.player.speed,
        rep: repeatToWire(state.player.repeat),
        shuf: shuffleOn,
        track: toPeerTrack(song),
        vol: state.player.volume,
    });
};

let unsubPlayer: (() => void) | null = null;
let unsubTimestamp: (() => void) | null = null;
let throttleTimer: null | ReturnType<typeof setTimeout> = null;
let inboundRetryTimer: null | ReturnType<typeof setTimeout> = null;
let lastPublishAt = 0;
let lastEdge: EdgeSnapshot | null = null;

/** Publish now and reset the throttle bookkeeping. */
const publishNow = (): void => {
    if (!isSyncEnabled() || !isPeerClientConnected()) return;
    if (throttleTimer) {
        clearTimeout(throttleTimer);
        throttleTimer = null;
    }
    // publishOwnState consults the loop guard at the single publish chokepoint
    // and returns false when the inbound-apply window suppressed the frame.
    const published = publishOwnState(buildCurrentState());
    if (published) {
        lastPublishAt = Date.now();
        lastEdge = snapshotEdge();
        return;
    }
    // Suppressed by the loop guard (we're mid-applying an inbound command).
    // Do NOT advance lastEdge/lastPublishAt — otherwise the settled
    // post-command state (e.g. the pause we just applied for a controller) is
    // recorded as already-published and never re-sent, so the controller's
    // mirror snaps back to our stale retained frame when its optimistic hold
    // expires. Re-arm a single trailing publish just past the window so the
    // confirmed state lands; if the window was extended by a burst, that
    // publish is suppressed again and re-arms until the burst ends.
    if (!inboundRetryTimer) {
        inboundRetryTimer = setTimeout(() => {
            inboundRetryTimer = null;
            schedulePublish();
        }, INBOUND_APPLY_WINDOW_MS + 20);
    }
};

/**
 * Schedule a throttled publish. Leading+trailing: if we haven't published
 * within PUBLISH_THROTTLE_MS we go immediately; otherwise we arm a trailing
 * timer so the final value of a burst still lands. An edge change bypasses the
 * throttle entirely (publish now).
 */
const schedulePublish = (): void => {
    if (!isSyncEnabled() || !isPeerClientConnected()) return;

    const edge = snapshotEdge();
    const isEdge = !lastEdge || edgesDiffer(lastEdge, edge);
    if (isEdge) {
        publishNow();
        return;
    }

    const elapsed = Date.now() - lastPublishAt;
    if (elapsed >= PUBLISH_THROTTLE_MS) {
        publishNow();
        return;
    }
    if (throttleTimer) return; // trailing publish already armed
    throttleTimer = setTimeout(() => {
        throttleTimer = null;
        publishNow();
    }, PUBLISH_THROTTLE_MS - elapsed);
};

/**
 * Start mirroring the local player onto the MQTT `state` topic. Idempotent —
 * a second call while already running is a no-op. Mounted from `use-peer-sync`
 * alongside the client lifecycle.
 */
export const startStatePublisher = (): void => {
    if (unsubPlayer) return; // already running
    log('state publisher started');
    lastEdge = null;
    lastPublishAt = 0;
    if (inboundRetryTimer) {
        clearTimeout(inboundRetryTimer);
        inboundRetryTimer = null;
    }
    // Player mutations: track change, pause/resume, queue edits, shuffle/repeat,
    // volume/mute, rate. zustand fires the listener on every set().
    unsubPlayer = usePlayerStoreBase.subscribe(() => schedulePublish());
    // Sub-second playhead: the timestamp store ticks far more often than the
    // player store mutates, so it's the high-frequency source the throttle
    // exists to tame. It never carries an edge field, so it always goes through
    // the throttle, never the immediate edge path.
    unsubTimestamp = useTimestampStoreBase.subscribe(() => schedulePublish());
    // Emit an initial snapshot so a controller that picks us right after boot
    // gets the retained truth immediately instead of waiting for the next tick.
    publishNow();
};

/**
 * Publish the current state even though nothing changed. For a fresh broker
 * connection: a paused player would otherwise stay silent and controllers would
 * see no track or queue.
 */
export const republishState = (): void => {
    if (!unsubPlayer) return;
    lastEdge = null;
    schedulePublish();
};

/** Stop mirroring. Idempotent. */
export const stopStatePublisher = (): void => {
    if (!unsubPlayer && !unsubTimestamp && !throttleTimer && !inboundRetryTimer) return;
    log('state publisher stopped');
    unsubPlayer?.();
    unsubTimestamp?.();
    unsubPlayer = null;
    unsubTimestamp = null;
    if (throttleTimer) {
        clearTimeout(throttleTimer);
        throttleTimer = null;
    }
    if (inboundRetryTimer) {
        clearTimeout(inboundRetryTimer);
        inboundRetryTimer = null;
    }
    lastEdge = null;
    lastPublishAt = 0;
};

/** Test-only: whether the publisher subscription is currently active. */
export const __isStatePublisherRunning = (): boolean => Boolean(unsubPlayer);
