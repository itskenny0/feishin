import { useQueryClient } from '@tanstack/react-query';
import { createElement, useEffect, useRef } from 'react';

import { queryKeys } from '/@/renderer/api/query-keys';
import { lyricsQueries } from '/@/renderer/features/lyrics/api/lyrics-api';
import { collectNeighborSongs } from '/@/renderer/features/player/hooks/use-prefetch-upcoming-covers';
import {
    usePlayerStoreBase,
    usePrefetchUpcomingLyrics,
    usePrefetchUpcomingLyricsCount,
    useSettingsStore,
} from '/@/renderer/store';
import { isShuffleEnabled, mapShuffledToQueueIndex } from '/@/renderer/store/player.store';
import { QueueSong } from '/@/shared/types/domain-types';

// Cap the recall of previously-prefetched song IDs so a long-running session
// (radio / random play / shuffle) doesn't grow this Set unbounded for the
// lifetime of the app. When the cap is hit, the oldest entries are evicted
// first so they're eligible for re-prefetching if they show up again later.
const PREFETCHED_RECALL_LIMIT = 500;

/**
 * Append a key to a bounded LRU-ish set (insertion order = recency). When
 * the cap is exceeded, drops the oldest entries until back under the cap.
 */
const rememberBounded = (set: Set<string>, key: string, limit: number): void => {
    // Re-insertion of an existing key bumps it to "newest" position because
    // JS Set iteration is insertion-order.
    if (set.has(key)) set.delete(key);
    set.add(key);
    if (set.size > limit) {
        const overflow = set.size - limit;
        const iter = set.values();
        for (let i = 0; i < overflow; i += 1) {
            const oldest = iter.next();
            if (!oldest.done) set.delete(oldest.value);
        }
    }
};

const useUpcomingLyricsPrefetch = () => {
    const queryClient = useQueryClient();
    const enabled = usePrefetchUpcomingLyrics();
    const count = usePrefetchUpcomingLyricsCount();
    const inflightRef = useRef<Set<string>>(new Set());
    const prefetchedRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        if (!enabled || count <= 0) return;

        const prefetchSongs = (songs: QueueSong[]) => {
            for (const song of songs) {
                if (!song?.id || !song?._serverId) continue;
                const cacheKey = `${song._serverId}:${song.id}`;
                if (inflightRef.current.has(cacheKey)) continue;
                if (prefetchedRef.current.has(cacheKey)) continue;

                // Skip when tanstack-query already has data for this song.
                // prefetchQuery is supposed to be a no-op when the data is
                // fresh, but we want to be defensive: even the call costs
                // a microtask and a cache lookup, and if the song has no
                // lyrics the queryFn runs against a 404 every time.
                const existing = queryClient.getQueryData(
                    queryKeys.songs.lyrics(song._serverId, { songId: song.id }),
                );
                if (existing !== undefined) {
                    rememberBounded(prefetchedRef.current, cacheKey, PREFETCHED_RECALL_LIMIT);
                    continue;
                }

                inflightRef.current.add(cacheKey);
                queryClient
                    .prefetchQuery(
                        lyricsQueries.songLyrics(
                            {
                                query: { songId: song.id },
                                serverId: song._serverId,
                            },
                            song,
                        ),
                    )
                    .finally(() => {
                        inflightRef.current.delete(cacheKey);
                        rememberBounded(prefetchedRef.current, cacheKey, PREFETCHED_RECALL_LIMIT);
                    });
            }
        };

        const upcomingFor = (state: ReturnType<typeof usePlayerStoreBase.getState>) => {
            const lyricsFetchEnabled = useSettingsStore.getState().lyrics.fetch;
            if (!lyricsFetchEnabled) return [];

            if (state.player.index < 0) return [];

            // Playback order, so shuffle warms the songs that actually come next.
            return collectNeighborSongs(state, count).upcoming;
        };

        // Prefetch immediately for the current state, then re-prefetch on
        // every (currentSong, queueLength, shuffle order) change, so appending
        // tracks or reshuffling while a song is mid-play also warms the cache.
        prefetchSongs(upcomingFor(usePlayerStoreBase.getState()));

        const unsubscribe = usePlayerStoreBase.subscribe(
            // Runs on every store change, so it must not build the queue.
            (state) => {
                const queueIndex = isShuffleEnabled(state)
                    ? mapShuffledToQueueIndex(state.player.index, state.queue.shuffled)
                    : state.player.index;
                return {
                    currentUniqueId: state.queue.default[queueIndex],
                    queueLength: state.queue.default.length,
                    shuffled: state.queue.shuffled,
                };
            },
            () => {
                prefetchSongs(upcomingFor(usePlayerStoreBase.getState()));
            },
            {
                equalityFn: (a, b) =>
                    a.currentUniqueId === b.currentUniqueId &&
                    a.queueLength === b.queueLength &&
                    a.shuffled === b.shuffled,
            },
        );

        return () => unsubscribe();
    }, [count, enabled, queryClient]);
};

const UpcomingLyricsPrefetchInner = () => {
    useUpcomingLyricsPrefetch();
    return null;
};

export const UpcomingLyricsPrefetch = () => {
    const enabled = usePrefetchUpcomingLyrics();
    if (!enabled) return null;
    return createElement(UpcomingLyricsPrefetchInner);
};
