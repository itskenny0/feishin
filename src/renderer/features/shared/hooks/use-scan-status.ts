import type { QueryClient } from '@tanstack/react-query';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';

import { queryKeys } from '/@/renderer/api/query-keys';
import { prepareExplicitRefresh } from '/@/renderer/cache';
import { eventEmitter } from '/@/renderer/events/event-emitter';
import { ITEM_LIST_REFRESH_ALL } from '/@/renderer/events/events';
import { sharedQueries } from '/@/renderer/features/shared/api/shared-api';
import { queryClient as appQueryClient } from '/@/renderer/lib/react-query';
import { useCurrentServerId } from '/@/renderer/store';

const SCAN_STATUS_POLL_INTERVAL_MS = 2000;
const SCAN_WATCH_TIMEOUT_MS = 30_000;

let isWatchingScan = false;
let hasSeenScanStart = false;
let watchTimeoutId: null | ReturnType<typeof setTimeout> = null;
const watchListeners = new Set<() => void>();

const subscribeWatchingScan = (listener: () => void) => {
    watchListeners.add(listener);
    return () => {
        watchListeners.delete(listener);
    };
};

const getIsWatchingScan = () => isWatchingScan;

const setIsWatchingScan = (value: boolean) => {
    if (isWatchingScan === value) {
        return;
    }

    isWatchingScan = value;
    for (const listener of watchListeners) {
        listener();
    }
};

const clearWatchTimeout = () => {
    if (watchTimeoutId !== null) {
        clearTimeout(watchTimeoutId);
        watchTimeoutId = null;
    }
};

const stopWatchingScan = () => {
    clearWatchTimeout();
    hasSeenScanStart = false;
    setIsWatchingScan(false);
};

const invalidateLibraryQueriesAfterScan = (queryClient: QueryClient, serverId: string) => {
    return Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.songs.root(serverId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.albums.root(serverId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.albumArtists.root(serverId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.artists.root(serverId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.genres.root(serverId) }),
        queryClient.invalidateQueries({ queryKey: [serverId, 'folders'] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.musicFolders.list(serverId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.search.root(serverId) }),
        queryClient.invalidateQueries({ queryKey: [serverId, 'tags'] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.roles.list(serverId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.playlists.root(serverId) }),
        queryClient.invalidateQueries({ queryKey: [serverId, 'home'] }),
        queryClient.invalidateQueries({ queryKey: ['home'] }),
    ]);
};

const refreshLibrary = (queryClient: QueryClient, serverId: string) => {
    // Under sync-first an invalidated query only re-reads the cache unless the
    // explicit-refresh window is open, and mounted lists need the event.
    prepareExplicitRefresh('all');
    eventEmitter.emit('ITEM_LIST_REFRESH', { key: ITEM_LIST_REFRESH_ALL });
    invalidateLibraryQueriesAfterScan(queryClient, serverId);
};

// A short scan can be over before a poll sees it, and a Jellyfin tag edit
// refreshes items without starting one, so a watch that sees no scan still
// refreshes.
export const startScanWatch = (serverId: string) => {
    clearWatchTimeout();
    hasSeenScanStart = false;
    setIsWatchingScan(true);
    watchTimeoutId = setTimeout(() => {
        watchTimeoutId = null;
        if (isWatchingScan && !hasSeenScanStart) {
            stopWatchingScan();
            refreshLibrary(appQueryClient, serverId);
        }
    }, SCAN_WATCH_TIMEOUT_MS);
};

const finishScanWatch = (queryClient: QueryClient, serverId: string) => {
    if (!hasSeenScanStart) {
        return;
    }

    clearWatchTimeout();
    hasSeenScanStart = false;
    setIsWatchingScan(false);
    refreshLibrary(queryClient, serverId);
};

eventEmitter.on('TAG_EDITED', ({ serverId }) => startScanWatch(serverId));

export const useScanStatus = () => {
    const serverId = useCurrentServerId();
    const queryClient = useQueryClient();
    const isWatching = useSyncExternalStore(subscribeWatchingScan, getIsWatchingScan);

    const query = useQuery({
        ...sharedQueries.scanStatus({
            options: {
                enabled: isWatching && Boolean(serverId),
                refetchInterval: SCAN_STATUS_POLL_INTERVAL_MS,
                retry: false,
                staleTime: 0,
                throwOnError: false,
            },
            query: null,
            serverId,
        }),
    });

    useEffect(() => {
        if (!isWatching || !query.isFetched || query.isFetching || !query.data || !serverId) {
            return;
        }

        if (query.data.scanning) {
            hasSeenScanStart = true;
            clearWatchTimeout();
            return;
        }

        // Keep polling until the scan has actually started, then stop when it finishes.
        if (hasSeenScanStart && !query.data.scanning) {
            finishScanWatch(queryClient, serverId);
        }
    }, [isWatching, query.data, query.isFetched, query.isFetching, queryClient, serverId]);

    return {
        ...query,
        isScanning: query.data?.scanning === true,
        isWatching,
    };
};

// The sidebar that shows the scan state is unmounted while the phone drawer is
// closed, so the layout mounts this to keep the polling going.
export const ScanStatusWatcher = () => {
    useScanStatus();
    return null;
};
