import isElectron from 'is-electron';
import debounce from 'lodash/debounce';
import { useEffect } from 'react';

import { getRemoteSongImageUrl } from '/@/renderer/features/remote/utils/remote-song-image-url';
import {
    subscribeCurrentTrack,
    subscribePlayerQueue,
    usePlayerStoreBase,
} from '/@/renderer/store/player.store';
import { useRemoteSettings } from '/@/renderer/store/settings.store';
import { QueueSong } from '/@/shared/types/domain-types';
import { RemoteQueueItem } from '/@/shared/types/remote-types';

const remote = isElectron() ? window.api.remote : null;

const toRemoteQueueItem = (song: QueueSong): RemoteQueueItem => ({
    album: song.album,
    artistName: song.artistName,
    duration: song.duration,
    id: song.id,
    imageUrl: getRemoteSongImageUrl(song),
    name: song.name,
    uniqueId: song._uniqueId,
});

/**
 * Pushes the current queue (cached + broadcast, not request/response — the
 * queue is live desktop-driven state, see remote-types.ts's ServerQueueState)
 * to the phone whenever it changes or the current track advances.
 */
export const useRemoteQueuePush = () => {
    const isRemoteEnabled = useRemoteSettings().enabled;

    useEffect(() => {
        if (!isRemoteEnabled || !remote) return;

        // Queue reorders/bulk-adds can fire rapidly — debounce like
        // remote-container.tsx already does for rating changes.
        const pushQueue = debounce(() => {
            const { getCurrentSong, getQueue } = usePlayerStoreBase.getState();
            remote?.updateQueue(
                getCurrentSong()?._uniqueId ?? null,
                getQueue().items.map(toRemoteQueueItem),
            );
        }, 250);

        pushQueue();

        const unsubQueue = subscribePlayerQueue(() => {
            pushQueue();
        });
        const unsubCurrentTrack = subscribeCurrentTrack(() => {
            pushQueue();
        });

        return () => {
            pushQueue.cancel();
            unsubQueue();
            unsubCurrentTrack();
        };
    }, [isRemoteEnabled]);
};

export const RemoteQueuePushHook = () => {
    useRemoteQueuePush();
    return null;
};
