// Removes rows the server no longer lists. Sweeps only ever add or replace
// rows, so without this a deleted album, song or playlist stays cached forever.

import type { LibraryCacheDb } from '../db';
import type { EntityType } from '../types';

import { useCacheStore } from '../store';

import { eventEmitter } from '/@/renderer/events/event-emitter';
import { queryClient } from '/@/renderer/lib/react-query';
import { logger } from '/@/renderer/utils/logger';
import { LibraryItem, SortKeyRandom } from '/@/shared/types/domain-types';

const DELETE_CHUNK = 500;

// A mismatch that a full pass cannot clear (a downloaded song that is gone from
// the server is kept on purpose) must not turn every sync into a full pass.
// Missing rows are worse than extra ones, so those wait a day, not a week.
const DAY_MS = 24 * 60 * 60 * 1000;
const EXTRA_ROWS_INTERVAL_MS = 7 * DAY_MS;

/**
 * Delete rows of `entity` that a complete pass did not see. The caller has
 * already established that the pass was complete; `confirm` is asked once more,
 * only when there is something to delete. Returns the number of deleted rows.
 */
export const pruneUnlistedRows = async (args: {
    confirm: () => Promise<boolean>;
    db: LibraryCacheDb;
    entity: EntityType;
    passStartedAt: number;
    seenIds: Set<string>;
    signal: AbortSignal;
}): Promise<number> => {
    const { confirm, db, entity, passStartedAt, seenIds, signal } = args;
    const table = db.table(entity);

    // Rows written since the pass began (a page opened meanwhile, a download)
    // are newer than the listing and stay.
    const older = (await table.where('__cachedAt').below(passStartedAt).primaryKeys()) as string[];
    let unlisted = older.filter((id) => !seenIds.has(id));

    if (entity === 'songs' && unlisted.length > 0) {
        // The offline view renders downloaded files from db.songs. Read the
        // index keys only: the rows can carry the audio itself.
        const downloaded = new Set(await db.mediaBlobs.orderBy('SongId').uniqueKeys());
        unlisted = unlisted.filter((id) => !downloaded.has(id));
    }

    if (unlisted.length === 0) return 0;
    if (!(await confirm())) {
        logger.info('[sync] prune skipped: server total changed during the pass', { entity });
        return 0;
    }

    let removed = 0;
    for (let i = 0; i < unlisted.length; i += DELETE_CHUNK) {
        if (signal.aborted) break;
        const ids = unlisted.slice(i, i + DELETE_CHUNK);
        await db.transaction('rw', [table, db.playlistSongs], async () => {
            await table.bulkDelete(ids);
            if (entity === 'playlists') {
                await db.playlistSongs.where('PlaylistId').anyOf(ids).delete();
            }
        });
        removed += ids.length;
    }
    logger.info('[sync] pruned rows the server no longer lists', { entity, removed });
    return removed;
};

const PRUNED_LISTS: Partial<Record<EntityType, { itemTypes: LibraryItem[]; keys: string[] }>> = {
    albums: { itemTypes: [LibraryItem.ALBUM], keys: ['albums'] },
    artists: {
        itemTypes: [LibraryItem.ALBUM_ARTIST, LibraryItem.ARTIST],
        keys: ['albumArtists', 'artists'],
    },
    genres: { itemTypes: [LibraryItem.GENRE], keys: ['genres'] },
    playlists: { itemTypes: [LibraryItem.PLAYLIST], keys: ['playlists'] },
    songs: { itemTypes: [LibraryItem.SONG], keys: ['songs'] },
};

/**
 * Every row behind a deleted one has moved up, so pages read before and after
 * the prune do not fit together. Lists and counts are read again, from the cache.
 * Detail queries are left alone: a deleted item's open page would only get a 404.
 */
export const announcePrunedRows = (entity: EntityType): void => {
    const serverId = useCacheStore.getState().activeServer?.serverId;
    const lists = PRUNED_LISTS[entity];
    if (!serverId || !lists) return;

    void queryClient.invalidateQueries({
        predicate: ({ queryKey: [server, key, kind, filter] }) =>
            server === serverId &&
            lists.keys.includes(key as string) &&
            (kind === 'count' ||
                // A Random list on screen would be reshuffled.
                ((kind === 'list' || kind === 'infiniteList') &&
                    (filter as undefined | { sortBy?: string })?.sortBy !== SortKeyRandom)),
    });
    // The infinite lists keep their rows outside react-query.
    eventEmitter.emit('LIST_ROWS_PRUNED', { itemTypes: lists.itemTypes, serverId });
};

/**
 * Make the next hydration run one full pass over `entity`, which prunes (or
 * fills in) whatever the finished one could not. At most once a day when rows may
 * be missing, else once a week. Only the persisted state changes: the pass that
 * found the problem did complete, so the live state stays `full` and a blocking
 * first-sync gate still releases.
 */
export const requestFullPass = async (
    db: LibraryCacheDb,
    entity: EntityType,
    rowsMissing: boolean,
    counts: Record<string, number | undefined>,
): Promise<void> => {
    const now = Date.now();
    const meta = await db.syncMeta.get(entity);
    const interval = rowsMissing ? DAY_MS : EXTRA_ROWS_INTERVAL_MS;
    if (!meta || now - (meta.lastFullPassRequestAt ?? 0) < interval) return;
    await db.syncMeta.put({
        ...meta,
        hydrationState: 'partial',
        lastFullPassRequestAt: now,
        nextStartIndex: 0,
    });
    logger.info('[sync] cache may not match the server, next sync runs a full pass', {
        entity,
        ...counts,
    });
};
