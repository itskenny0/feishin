import { api } from '/@/renderer/api';
import { prepareExplicitRefresh } from '/@/renderer/cache';
import { getActiveCacheDb } from '/@/renderer/cache/db';
import { dropThumbnail, resolveThumbnailWithBytes } from '/@/renderer/cache/images';
import { useAuthStore } from '/@/renderer/store/auth.store';
import { THUMBNAIL_UPGRADED_EVENT } from '/@/shared/components/image/use-native-image';
import { LibraryItem } from '/@/shared/types/domain-types';

// Covers are served from the local cache by item id, and a new cover can keep
// the same id, so the cached copies have to be dropped and fetched again.
const refetchCovers = async (serverId: string, artistId: string): Promise<void> => {
    const db = getActiveCacheDb();
    if (!db || serverId !== useAuthStore.getState().currentServer?.id) return;

    const rows = await db.thumbnails.where('ItemId').equals(artistId).toArray();
    // All of them first: a size that is still cached would stand in for the others.
    await Promise.all(rows.map((row) => dropThumbnail(db, row)));

    for (const row of rows) {
        const request = api.controller.getImageRequest({
            apiClientProps: { serverId },
            query: {
                id: artistId,
                itemType: LibraryItem.ALBUM_ARTIST,
                size: row.Size || undefined,
            },
        });
        if (!request) continue;
        // The URL is unchanged, so the HTTP cache would hand back the old image.
        const url = new URL(request.url);
        url.searchParams.set('_', String(Date.now()));
        const { bytes } = await resolveThumbnailWithBytes(
            artistId,
            row.Variant,
            { ...request, url: url.toString() },
            { targetPx: row.Size },
        );
        if (bytes === 0) continue;
        // Covers already on screen keep the old picture until told.
        window.dispatchEvent(
            new CustomEvent(THUMBNAIL_UPGRADED_EVENT, {
                detail: { itemId: artistId, replaced: true, variant: row.Variant },
            }),
        );
    }
};

export const refreshArtistImage = (serverId: string, artistId?: string): void => {
    // Sync-first would otherwise answer the refetch from the old cached row.
    prepareExplicitRefresh('albumArtists');
    if (!artistId) return;
    void refetchCovers(serverId, artistId).catch((err) =>
        console.warn('[cache] artist cover refresh failed', { artistId, err }),
    );
};
