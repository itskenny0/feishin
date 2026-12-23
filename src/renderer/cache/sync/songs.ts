import type { LibraryCacheDb } from '../db';
import type { CachedSong } from '../types';
import type { SweepContext } from './sweep';

import { toCachedSongRow } from '../row-mappers';
import { ALL_MUSIC_FOLDERS, runSweep } from './sweep';

import { controller } from '/@/renderer/api/controller';
import { ServerListItem, SongListSort, SortOrder } from '/@/shared/types/domain-types';

// Safety margin shaved off `lastFullSyncAt` before using it as a delta
// cutoff. Server clocks and our local clock can drift by a few seconds,
// and an item created at the exact instant of the previous sync might
// otherwise be skipped on this one.
const DELTA_SAFETY_MS = 60_000;

// Lean Jellyfin Fields for the SWEEP path only (overrides the heavier
// JF_FIELDS.SONG via _custom — note that constant is shared by EVERY song path
// incl. playback queue building, so it must NOT be edited directly). Drops
// People, Tags, ProviderIds, ParentId - none read by the
// cache/search/filter/sort/index path. KEEPS: DateCreated (drives the delta
// short-circuit), Genres (Jellyfin only returns GenreItems, the source of
// `genres`, when it is requested), MediaSources (the `channels` offline sort),
// SortName (name sort). Detail / queue / playlist / download fetches keep the full fields.
const LEAN_SONG_SWEEP_FIELDS = ['DateCreated', 'Genres', 'MediaSources', 'SortName'];

const fetchSongsPage =
    (server: ServerListItem, deltaMode: boolean) =>
    async (
        startIndex: number,
        limit: number,
        signal: AbortSignal,
    ): Promise<{ items: CachedSong[]; total: number }> => {
        const result = await controller.getSongList({
            apiClientProps: { serverId: server.id, signal },
            query: {
                _custom: {
                    EnableTotalRecordCount: startIndex === 0,
                    Fields: LEAN_SONG_SWEEP_FIELDS,
                },
                limit,
                musicFolderId: ALL_MUSIC_FOLDERS,
                sortBy: deltaMode ? SongListSort.RECENTLY_ADDED : SongListSort.NAME,
                sortOrder: deltaMode ? SortOrder.DESC : SortOrder.ASC,
                startIndex,
            },
        });

        return {
            items: (result?.items ?? []).map(toCachedSongRow),
            // Only page 1 asks for the count. With it suppressed, Jellyfin 10.11
            // reports the page length as TotalRecordCount, which runSweep would
            // take as the library total and stop after two pages.
            total: startIndex === 0 ? (result?.totalRecordCount ?? 0) : 0,
        };
    };

const writeSongsPage = async (db: LibraryCacheDb, items: CachedSong[]): Promise<void> => {
    await db.songs.bulkPut(items);
};

const songCreatedAtMs = (song: CachedSong): number | undefined => {
    // Jellyfin's `createdAt` is the original ingest timestamp; sort by
    // RECENTLY_ADDED orders by it. We compare against the user's
    // `lastFullSyncAt` to short-circuit pagination once we've walked
    // past the items added since then.
    const created = song.Payload.createdAt;
    if (!created) return undefined;
    const ms = Date.parse(created);
    return Number.isFinite(ms) ? ms : undefined;
};

export const runSongsSweep = async (
    ctx: SweepContext,
    server: ServerListItem,
): Promise<boolean> => {
    const meta = await ctx.db.syncMeta.get('songs');
    const deltaCutoffMs =
        meta?.lastFullSyncAt && meta.hydrationState === 'full'
            ? meta.lastFullSyncAt - DELTA_SAFETY_MS
            : undefined;
    console.info('[cache] sweep:songs dispatching with server', {
        baseUrl: server.url,
        delta: deltaCutoffMs !== undefined,
        serverId: server.id,
    });
    return runSweep<CachedSong>({
        ctx,
        deltaCutoffMs,
        fetchPage: fetchSongsPage(server, deltaCutoffMs !== undefined),
        itemDateMs: songCreatedAtMs,
        reconcile: { id: (row) => row.Id },
        writePage: writeSongsPage,
    });
};
