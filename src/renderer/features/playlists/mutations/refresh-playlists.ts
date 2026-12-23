// Sync-first never revalidates a cache hit, so a playlist edit has to be written
// into the cache itself or it is lost on the next mount or restart.

import { QueryClient } from '@tanstack/react-query';

import { controller } from '/@/renderer/api/controller';
import { queryKeys } from '/@/renderer/api/query-keys';
import {
    getActiveCacheDb,
    markSearchDirty,
    prepareExplicitRefresh,
    toCachedPlaylistRow,
} from '/@/renderer/cache';
import { getActiveCacheDbFor } from '/@/renderer/cache/db';
import { clearInfiniteListMaps } from '/@/renderer/components/item-list/helpers/item-list-infinite-loader';
import { eventEmitter } from '/@/renderer/events/event-emitter';
import { dropCachedPlaylistSongs } from '/@/renderer/features/playlists/queries/playlists-queries';
import { LibraryItem } from '/@/shared/types/domain-types';
import { ItemListKey } from '/@/shared/types/types';

/** Writes the server's current copy of one playlist into the cache. */
export const cachePlaylist = async (serverId: string, playlistId: string): Promise<void> => {
    const db = getActiveCacheDbFor(serverId);
    if (!db) return;
    try {
        const playlist = await controller.getPlaylistDetail({
            apiClientProps: { serverId },
            query: { id: playlistId },
        });
        if (!playlist) return;
        await db.playlists.put(toCachedPlaylistRow(playlist));
        markSearchDirty('playlists');
    } catch (err) {
        console.warn('[cache] playlists: write-through failed', { id: playlistId }, err);
    }
};

export const renameCachedPlaylist = async (playlistId: string, name: string): Promise<void> => {
    try {
        await getActiveCacheDb()?.playlists.update(playlistId, {
            'Payload.name': name,
            SortName: name.toLowerCase(),
        });
        markSearchDirty('playlists');
    } catch (err) {
        console.warn('[cache] playlists: rename write-through failed', { id: playlistId }, err);
    }
};

export const removeCachedPlaylist = async (playlistId: string): Promise<void> => {
    await dropCachedPlaylistSongs(playlistId);
    try {
        await getActiveCacheDb()?.playlists.delete(playlistId);
        markSearchDirty('playlists');
    } catch (err) {
        console.warn('[cache] playlists: drop row failed', { id: playlistId }, err);
    }
};

/**
 * Makes every playlist list re-read after a create, rename or delete. Pass the
 * deleted id so its still-open detail page is not refetched into a 404.
 */
export const refreshPlaylistLists = (
    queryClient: QueryClient,
    serverId: string,
    deletedId?: string,
): void => {
    prepareExplicitRefresh('playlists');
    void queryClient.invalidateQueries({
        predicate: deletedId ? (query) => !query.queryKey.includes(deletedId) : undefined,
        queryKey: queryKeys.playlists.root(serverId),
    });
    // The infinite list keeps its rows outside react-query.
    clearInfiniteListMaps(serverId, LibraryItem.PLAYLIST);
    eventEmitter.emit('ITEM_LIST_REFRESH', { key: ItemListKey.PLAYLIST });
};

/** After a playlist's tracks, name or rules changed on the server. */
export const refreshPlaylistAfterEdit = async (
    queryClient: QueryClient,
    serverId: string,
    playlistId: string,
): Promise<void> => {
    await dropCachedPlaylistSongs(playlistId);
    await cachePlaylist(serverId, playlistId);
    // The root also covers the song ids read by the skip-duplicates check.
    refreshPlaylistLists(queryClient, serverId);
};
