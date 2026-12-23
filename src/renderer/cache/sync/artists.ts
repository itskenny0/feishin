import type { ArtistKind, CachedArtist } from '../types';
import type { SweepContext } from './sweep';

import { putArtistRows, toCachedArtistRow } from '../row-mappers';
import { requestFullPass } from './reconcile';
import { ALL_MUSIC_FOLDERS, fetchPageWithRetry, runSweep } from './sweep';

import { controller } from '/@/renderer/api/controller';
import {
    AlbumArtistListSort,
    ArtistListSort,
    ServerListItem,
    SortOrder,
} from '/@/shared/types/domain-types';

const DELTA_SAFETY_MS = 60_000;

// Sweep both AlbumArtist (album-grouping) and Artist (track-credit) kinds in
// a single logical "artists" sweep. The Jellyfin API splits these two roles
// across `getAlbumArtistList` and `getArtistList`; without sweeping both the
// song-artist grid never hits cache (loadArtistsRows filters on Kind 'Artist').
// Most ids come back from both endpoints. The table holds one row per id, so
// `putArtistRows` merges the kinds instead of letting the second pass win.

const fetchAlbumArtistPage = async (
    server: ServerListItem,
    startIndex: number,
    limit: number,
    deltaMode: boolean,
    signal: AbortSignal,
): Promise<{ items: CachedArtist[]; total: number }> => {
    const result = await controller.getAlbumArtistList({
        apiClientProps: { serverId: server.id, signal },
        query: {
            limit,
            musicFolderId: ALL_MUSIC_FOLDERS,
            sortBy: deltaMode ? AlbumArtistListSort.RECENTLY_ADDED : AlbumArtistListSort.NAME,
            sortOrder: deltaMode ? SortOrder.DESC : SortOrder.ASC,
            startIndex,
        },
    });

    const items: CachedArtist[] = (result?.items ?? []).map((artist) => ({
        ...toCachedArtistRow(artist, 'AlbumArtist'),
        AlbumArtistId: artist.id,
        DateLastSaved: artist.lastPlayedAt ?? '',
        SortName: artist.name,
    }));

    return {
        items,
        total: result?.totalRecordCount ?? 0,
    };
};

const fetchArtistPage = async (
    server: ServerListItem,
    startIndex: number,
    limit: number,
    deltaMode: boolean,
    signal: AbortSignal,
): Promise<{ items: CachedArtist[]; total: number }> => {
    const result = await controller.getArtistList({
        apiClientProps: { serverId: server.id, signal },
        query: {
            limit,
            musicFolderId: ALL_MUSIC_FOLDERS,
            sortBy: deltaMode ? ArtistListSort.RECENTLY_ADDED : ArtistListSort.NAME,
            sortOrder: deltaMode ? SortOrder.DESC : SortOrder.ASC,
            startIndex,
        },
    });

    const items: CachedArtist[] = (result?.items ?? []).map((artist) => ({
        ...toCachedArtistRow(artist, 'Artist'),
        AlbumArtistId: artist.id,
        DateLastSaved: artist.lastPlayedAt ?? '',
        SortName: artist.name,
    }));

    return {
        items,
        total: result?.totalRecordCount ?? 0,
    };
};

const artistCreatedAtMs = (artist: CachedArtist): number | undefined => {
    const created = artist.Payload.createdAt;
    if (!created) return undefined;
    const ms = Date.parse(created);
    return Number.isFinite(ms) ? ms : undefined;
};

// Probe a kind's total, with the same retries a page gets. Throws when the
// server keeps failing: treating that as "no artists of this kind" would mark
// the entity synced with a whole kind missing.
const probeTotal = async (
    fetcher: typeof fetchArtistPage,
    server: ServerListItem,
    signal: AbortSignal,
): Promise<number> => {
    const { total } = await fetchPageWithRetry(
        (limit) => fetcher(server, 0, limit, false, signal),
        signal,
        'artists',
        0,
        1,
    );
    return total;
};

// Build a virtual paginator that runSweep can drive as if it were a single
// stream (full passes only). Cumulative `startIndex` from runSweep is split
// across the two kinds using the AlbumArtist total as the boundary. A short
// AlbumArtist page is padded from the Artist kind so runSweep doesn't take it
// for the final page of the sweep.
const buildVirtualFetcher = (
    server: ServerListItem,
    albumArtistTotal: number,
    artistTotal: number,
) => {
    // The boundary stays fixed for the pass, but the reported total follows the
    // server so runSweep notices when either list changed underneath it.
    const totals = { AlbumArtist: albumArtistTotal, Artist: artistTotal };

    return async (
        startIndex: number,
        limit: number,
        signal: AbortSignal,
    ): Promise<{ items: CachedArtist[]; total: number }> => {
        const items: CachedArtist[] = [];
        if (startIndex < albumArtistTotal) {
            const page = await fetchAlbumArtistPage(server, startIndex, limit, false, signal);
            totals.AlbumArtist = page.total;
            items.push(...page.items);
        }
        if (items.length < limit && artistTotal > 0) {
            const offset = Math.max(0, startIndex - albumArtistTotal);
            const page = await fetchArtistPage(server, offset, limit - items.length, false, signal);
            totals.Artist = page.total;
            items.push(...page.items);
        }
        return { items, total: totals.AlbumArtist + totals.Artist };
    };
};

// A newest-first pass stops at the first item older than the cutoff, so the two
// kinds cannot share one: each gets its own pass with the same cutoff, and the
// entity only counts as synced after both.
const runArtistsDelta = async (
    ctx: SweepContext,
    server: ServerListItem,
    deltaCutoffMs: number,
): Promise<boolean> => {
    const totals: Partial<Record<ArtistKind, number>> = {};
    const runKind = (kind: ArtistKind, fetcher: typeof fetchArtistPage, finalize: boolean) =>
        runSweep<CachedArtist>({
            ctx,
            deltaCutoffMs,
            fetchPage: async (startIndex, limit, signal) => {
                const page = await fetcher(server, startIndex, limit, true, signal);
                totals[kind] ??= page.total;
                return page;
            },
            finalize,
            itemDateMs: artistCreatedAtMs,
            writePage: putArtistRows,
        });

    if (!(await runKind('AlbumArtist', fetchAlbumArtistPage, false))) return false;
    if (!(await runKind('Artist', fetchArtistPage, true))) return false;

    const cachedCount = (kind: ArtistKind) => ctx.db.artists.where('Kind').equals(kind).count();
    const [albumArtists, artists] = await Promise.all([
        cachedCount('AlbumArtist'),
        cachedCount('Artist'),
    ]);
    const { AlbumArtist: serverAlbumArtists = 0, Artist: serverArtists = 0 } = totals;
    if (albumArtists !== serverAlbumArtists || artists !== serverArtists) {
        const rowsMissing = albumArtists < serverAlbumArtists || artists < serverArtists;
        await requestFullPass(ctx.db, 'artists', rowsMissing, {
            albumArtists,
            artists,
            serverAlbumArtists,
            serverArtists,
        });
    }
    return true;
};

export const runArtistsSweep = async (
    ctx: SweepContext,
    server: ServerListItem,
): Promise<boolean> => {
    const meta = await ctx.db.syncMeta.get('artists');
    const deltaCutoffMs =
        meta?.lastFullSyncAt && meta.hydrationState === 'full'
            ? meta.lastFullSyncAt - DELTA_SAFETY_MS
            : undefined;

    console.info('[cache] sweep:artists dispatching with server', {
        baseUrl: server.url,
        delta: deltaCutoffMs !== undefined,
        serverId: server.id,
    });

    if (deltaCutoffMs !== undefined) return runArtistsDelta(ctx, server, deltaCutoffMs);

    // Probe both kinds upfront so the virtual paginator can route any
    // cumulative startIndex (including a resume offset from a partially
    // completed prior sweep) to the correct backend call without guessing.
    let albumArtistTotal: number;
    let artistTotal: number;
    try {
        albumArtistTotal = await probeTotal(fetchAlbumArtistPage, server, ctx.signal);
        artistTotal = await probeTotal(fetchArtistPage, server, ctx.signal);
    } catch (err) {
        if (ctx.signal.aborted) {
            console.info('[cache] sweep:artists aborted during probe');
        } else {
            // Return, not throw: a throw would make hydrate skip every later
            // entity. The checkpoint is untouched, so the next run retries.
            console.warn('[cache] sweep:artists probe failed, artists stay unsynced', err);
        }
        return false;
    }

    console.info('[cache] sweep:artists kinds probed', { albumArtistTotal, artistTotal });

    return runSweep<CachedArtist>({
        ctx,
        fetchPage: buildVirtualFetcher(server, albumArtistTotal, artistTotal),
        reconcile: { entry: (row) => `${row.Kind}:${row.Id}`, id: (row) => row.Id },
        writePage: putArtistRows,
    });
};
