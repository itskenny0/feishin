import type {
    RemoteDevice,
    RemoteMirrored,
    RemoteMirroredPlayState,
} from '/@/renderer/features/jellyfin-remote-target/types';
import type { ServerListItemWithCredential, Song } from '/@/shared/types/domain-types';

import { remoteTargetApi } from '/@/renderer/features/jellyfin-remote-target/api/remote-target-api';
import { jfNormalize } from '/@/shared/api/jellyfin/jellyfin-normalize';

const MAX_QUEUE_HYDRATE = 200;

const ticksToMs = (ticks: number | undefined): number =>
    typeof ticks === 'number' ? Math.floor(ticks / 10_000) : 0;

/**
 * Build the play-state slice from a raw Jellyfin session.
 */
export const derivePlayState = (session: any): RemoteMirroredPlayState => ({
    // Jellyfin reports `IsMuted` independently of `VolumeLevel`; a session can
    // sit at volume 50 with IsMuted=true. We mirror the bool faithfully so the
    // controller's mute button reflects what the target actually shows.
    isMuted: Boolean(session?.PlayState?.IsMuted),
    isPaused: Boolean(session?.PlayState?.IsPaused),
    positionMs: ticksToMs(session?.PlayState?.PositionTicks),
    positionSampledAt: Date.now(),
    repeatMode:
        typeof session?.PlayState?.RepeatMode === 'string'
            ? session.PlayState.RepeatMode
            : 'RepeatNone',
    shuffle: session?.PlayState?.PlaybackOrder === 'Shuffle',
    volume:
        typeof session?.PlayState?.VolumeLevel === 'number' ? session.PlayState.VolumeLevel : 100,
});

export const deriveNowPlayingItem = (
    session: any,
    server: ServerListItemWithCredential,
): null | Song => {
    if (!session?.NowPlayingItem) return null;
    try {
        return jfNormalize.song(session.NowPlayingItem, server);
    } catch {
        return null;
    }
};

interface MirrorResult {
    /** Run this *after* the synchronous mirror is applied, to fill in the queue. */
    hydrateQueue: (() => Promise<Song[]>) | null;
    mirrored: Partial<RemoteMirrored>;
    /**
     * The (truncated) id-set the sink should cache to detect a *real* queue
     * change on the next tick. Always populated when hydrateQueue is set;
     * undefined otherwise.
     */
    queueIds?: string[];
    /** Resolved index in the (post-hydrate) queue. -1 if not resolvable. */
    queueIndex: number;
}

/**
 * Compute the mirrored update for a single session payload.
 *
 * The caller does:
 *     actions.setMirrored(result.mirrored)
 *     if (result.hydrateQueue) {
 *         const queue = await result.hydrateQueue();
 *         actions.setMirrored({ queue, queueIndex: result.queueIndex });
 *     }
 */
export const mirrorSession = (
    session: any,
    server: ServerListItemWithCredential,
    previousQueueIds: string[],
): MirrorResult => {
    const playState = derivePlayState(session);
    const nowPlayingItem = deriveNowPlayingItem(session, server);
    const capabilities = Array.isArray(session?.SupportedCommands) ? session.SupportedCommands : [];

    const rawQueue: any[] = Array.isArray(session?.NowPlayingQueue) ? session.NowPlayingQueue : [];
    const queueIds = rawQueue
        .map((q) => q?.Id)
        .filter((id): id is string => typeof id === 'string');

    // Queues longer than MAX_QUEUE_HYDRATE are hydrated and cached truncated
    // — so compare the truncated id-set against the cache to decide whether
    // a re-hydrate is actually needed. Comparing the full queueIds vs the
    // truncated cache made `queueChanged` always true for oversized queues
    // and re-hydrated every poll tick. Fix: normalise both sides to the
    // truncated window.
    const compareIds =
        queueIds.length > MAX_QUEUE_HYDRATE ? queueIds.slice(0, MAX_QUEUE_HYDRATE) : queueIds;

    const queueChanged =
        compareIds.length !== previousQueueIds.length ||
        compareIds.some((id, i) => previousQueueIds[i] !== id);

    const result: MirrorResult = {
        hydrateQueue: null,
        mirrored: { capabilities, nowPlayingItem, playState, queueIds },
        queueIndex: -1,
    };

    if (queueChanged && queueIds.length === 0) {
        // A2: the target cleared its queue (playback stopped / queue emptied).
        // Signal an empty id-set so the sink pushes queue:[] / queueIndex:-1 and
        // resets its per-device cache. Without this, both queue branches below
        // are gated on `queueIds.length > 0`, so neither runs and the prior
        // (now-defunct) track list lives on in the mirror forever even though
        // nowPlayingItem is correctly cleared.
        result.queueIds = [];
        result.queueIndex = -1;
    } else if (queueChanged && queueIds.length > 0) {
        const toFetch = compareIds;
        result.hydrateQueue = async () =>
            (await remoteTargetApi.hydrateSongs({ itemIds: toFetch, server })) as Song[];
        result.queueIds = compareIds;
        const currentItemId: null | string = session?.NowPlayingItem?.Id ?? null;
        // A1: resolve the index against the SAME truncated window we hydrate and
        // cache (`compareIds`), not the full `queueIds`. For an oversized queue
        // whose now-playing item sits past MAX_QUEUE_HYDRATE this yields -1
        // ("unknown" — handled by both the sink and the queue panel) instead of
        // an index that points past the hydrated array.
        result.queueIndex = currentItemId ? compareIds.indexOf(currentItemId) : -1;
    } else if (queueIds.length > 0) {
        // No re-hydrate; recompute index against the existing (truncated) queue.
        const currentItemId: null | string = session?.NowPlayingItem?.Id ?? null;
        result.queueIndex = currentItemId ? compareIds.indexOf(currentItemId) : -1;
        // Don't touch mirrored.queue at all when ids unchanged.
    }

    return result;
};

/**
 * Sift the full /Sessions response down to the session matching deviceId, if any.
 */
export const findSessionForDevice = (
    sessions: RemoteDevice[],
    deviceId: null | string,
): null | RemoteDevice => {
    if (!deviceId) return null;
    return sessions.find((s) => s.deviceId === deviceId) ?? null;
};
