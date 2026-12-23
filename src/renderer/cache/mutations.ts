// Durable optimistic mutation queue for the local-first cache.
//
// Favourite / rating / play-count writes go through enqueueMutation(): we apply an
// optimistic patch to the Dexie cache, persist a queued row so the work
// survives reloads, and then drain the queue in FIFO order with retry and
// rollback. The store's pendingMutations counter is kept in sync so the UI
// can render a "saving..." indicator.

import { nanoid } from 'nanoid/non-secure';

import type { LibraryCacheDb } from './db';
import type {
    CachedAlbum,
    CachedArtist,
    CachedFavorite,
    CachedFavoriteKind,
    CachedPlaylistSong,
    CachedSong,
    MutationOp,
    MutationRow,
} from './types';

import { getActiveCacheDb, getActiveCacheDbFor } from './db';
import { markSortedDirty, patchCachedRow } from './local-cache';
import { songOwnCoverId, toCachedPlaylistRow } from './row-mappers';
import { useCacheStore } from './store';

import { controller } from '/@/renderer/api/controller';
import { queryKeys } from '/@/renderer/api/query-keys';
import { eventEmitter } from '/@/renderer/events/event-emitter';
import { CONNECTIVITY_EVENT, getIsOnline, probeReachability } from '/@/renderer/lib/network-status';
import { queryClient } from '/@/renderer/lib/react-query';
import { useAuthStore } from '/@/renderer/store';
import { toast } from '/@/shared/components/toast/toast';
import {
    FavoriteArgs,
    LibraryItem,
    ScrobbleArgs,
    ServerType,
    SetRatingArgs,
} from '/@/shared/types/domain-types';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

// A backoff sleep that is short-circuited by a reconnect event. Whichever
// fires first wins; the loser's listener/timer is cleaned up.
const backoffSleep = (ms: number): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timed = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
    });
    if (typeof window === 'undefined') {
        return timed;
    }
    let handler: ((e: Event) => void) | undefined;
    const reconnected = new Promise<void>((resolve) => {
        handler = (e: Event) => {
            const detail = (e as CustomEvent<{ online?: boolean }>).detail;
            if (detail?.online) {
                resolve();
            }
        };
        window.addEventListener(CONNECTIVITY_EVENT, handler);
    });
    return Promise.race([timed, reconnected]).finally(() => {
        if (timer) {
            clearTimeout(timer);
        }
        if (handler) {
            window.removeEventListener(CONNECTIVITY_EVENT, handler);
        }
    });
};

const safeStringify = (value: unknown): string => {
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
};

export const idempotencyKey = (op: MutationOp, args: unknown, userId: string): string =>
    `${op}:${userId}:${safeStringify(args)}`;

export const backoffMs = (attempts: number): number => Math.min(30_000, 1_000 * 2 ** attempts);

// Cap retries for a single mutation. The backoff sequence (1s, 2s, 4s, ..., capped
// at 30s) means MAX_ATTEMPTS=8 spans roughly ~2 minutes of total wait before we
// give up and surface a single toast. Without this cap, a change the server keeps
// answering with an error stalls the FIFO queue forever. Failures while the server
// is unreachable don't count: the queue waits for the reconnect instead.
const MAX_ATTEMPTS = 8;

// A play that got no answer from a reachable server (a slow scrobble plugin, for
// example) was probably recorded, and every resend can record it again.
const MAX_UNANSWERED_PLAY_ATTEMPTS = 3;

// Apply ±25% jitter to the backoff so a burst of failing rows doesn't
// synchronise their retry storms across worker iterations.
const jitteredBackoffMs = (attempts: number): number =>
    Math.round(backoffMs(attempts) * (0.75 + Math.random() * 0.5));

// Throttle the "gave up after N retries" toast so a chain of mutations failing
// back-to-back against the same dead server only nags the user once per window.
const GIVE_UP_TOAST_THROTTLE_MS = 30_000;
let lastGiveUpToastAt = 0;
const maybeNotifyGaveUp = (): void => {
    const now = Date.now();
    if (now - lastGiveUpToastAt < GIVE_UP_TOAST_THROTTLE_MS) {
        return;
    }
    lastGiveUpToastAt = now;
    toast.error({
        message: 'Failed to sync a change after several retries — your library may be out of date.',
    });
};

const httpStatusOf = (err: unknown): number | undefined => {
    if (err && typeof err === 'object') {
        const e = err as { response?: { status?: number }; status?: number };
        return e.response?.status ?? e.status;
    }
    return undefined;
};

export const isRetryable = (err: unknown): boolean => {
    const status = httpStatusOf(err);
    if (status === undefined) {
        // No response = network/transport error, worth retrying.
        return true;
    }
    if (status === 408 || status === 429) {
        return true;
    }
    if (status >= 500) {
        return true;
    }
    return false;
};

export const isConflict = (err: unknown): boolean => httpStatusOf(err) === 409;

const setPendingCount = async (): Promise<void> => {
    const db = getActiveCacheDb();
    if (!db) {
        useCacheStore.getState().actions.setPendingMutations(0);
        return;
    }
    const n = await db.mutationQueue.where('status').notEqual('failed').count();
    useCacheStore.getState().actions.setPendingMutations(n);
};

const cachedKindFromLibraryItem = (
    type: LibraryItem | string | undefined,
): CachedFavoriteKind | undefined => {
    switch (type) {
        case LibraryItem.ALBUM:
            return 'Album';
        // Both artist kinds share one server-side favourite record; the sweep
        // and every reader use the 'AlbumArtist' bucket.
        case LibraryItem.ALBUM_ARTIST:
        case LibraryItem.ARTIST:
            return 'AlbumArtist';
        case LibraryItem.PLAYLIST:
            return 'Playlist';
        case LibraryItem.PLAYLIST_SONG:
        case LibraryItem.QUEUE_SONG:
        case LibraryItem.SONG:
            return 'Song';
        default:
            return undefined;
    }
};

// ---------------------------------------------------------------------------
// Snapshot shapes — discriminated unions so rollback can restore both
// "row existed" and "row didn't exist" cases cleanly.
// ---------------------------------------------------------------------------

// Prior cached entity row, captured so a favorite/rating rollback restores the
// patched Payload exactly. We only ever patch rows that already exist, so each
// snapshot carries a concrete prior row to put back.
type EntityPayloadSnapshot =
    | { row: CachedAlbum; table: 'albums' }
    | { row: CachedArtist; table: 'artists' }
    | { row: CachedPlaylistSong; table: 'playlistSongs' }
    | { row: CachedSong; table: 'songs' };

type FavoriteRowSnapshot =
    { key: [string, string]; kind: 'delete' } | { kind: 'restore'; row: CachedFavorite };

interface FavoriteSnapshot {
    // Entity rows (db.albums/artists/songs) whose Payload we patched so the
    // change shows on cache-served list rows. Optional: absent on no-op paths.
    entities?: EntityPayloadSnapshot[];
    rows: FavoriteRowSnapshot[];
}

// Write one entity row and hand it to the in-memory row cache, so the lists show
// it without re-reading the whole table.
const putEntityRow = async (db: LibraryCacheDb, entity: EntityPayloadSnapshot): Promise<void> => {
    if (entity.table === 'albums') {
        await db.albums.put(entity.row);
        patchCachedRow('albums', entity.row);
    } else if (entity.table === 'artists') {
        await db.artists.put(entity.row);
        // Which list(s) hold the artist depends on its kind; the patch skips a
        // list without it.
        patchCachedRow('albumArtists', entity.row);
        patchCachedRow('artists', entity.row);
    } else if (entity.table === 'playlistSongs') {
        // The playlist may have been edited or synced since the row was read.
        const { ListOrder, PlaylistId, SongId } = entity.row;
        const current = await db.playlistSongs.get([PlaylistId, ListOrder]);
        if (current?.SongId === SongId) await db.playlistSongs.put(entity.row);
    } else {
        await db.songs.put(entity.row);
        patchCachedRow('songs', entity.row);
    }
};

// Patch the cached entity row's Payload (db.albums/artists/songs/playlistSongs) so
// a favorite or rating change reflects on cache-served LIST rows - those render
// straight from db.<entity>.Payload, while applyFavorite/setRating otherwise only touch
// the db.favorites table (used for filters/sorts, not row glyphs). Records the
// prior row in `out` for rollback. Only patches rows already present in cache;
// a missing entity will be materialised correctly by the next sweep/refetch, so
// inventing a partial row here would be wrong.
const patchCachedEntityPayload = async (
    db: LibraryCacheDb,
    kind: CachedFavoriteKind,
    id: string,
    patch: { userFavorite?: boolean; userRating?: null | number },
    out: EntityPayloadSnapshot[],
): Promise<void> => {
    const now = Date.now();
    if (kind === 'Album') {
        const cached = await db.albums.get(id);
        if (cached) {
            out.push({ row: cached, table: 'albums' });
            const row = { ...cached, __cachedAt: now, Payload: { ...cached.Payload, ...patch } };
            await putEntityRow(db, { row, table: 'albums' });
        }
    } else if (kind === 'AlbumArtist') {
        const cached = await db.artists.get(id);
        if (cached) {
            out.push({ row: cached, table: 'artists' });
            const row = { ...cached, __cachedAt: now, Payload: { ...cached.Payload, ...patch } };
            await putEntityRow(db, { row, table: 'artists' });
        }
    } else if (kind === 'Song') {
        const cached = await db.songs.get(id);
        if (cached) {
            out.push({ row: cached, table: 'songs' });
            const row = { ...cached, __cachedAt: now, Payload: { ...cached.Payload, ...patch } };
            await putEntityRow(db, { row, table: 'songs' });
        }
        // Playlist pages and playlist queues render their own copy of the song.
        const playlistRows = await db.playlistSongs.where('SongId').equals(id).toArray();
        for (const row of playlistRows) out.push({ row, table: 'playlistSongs' });
        await db.playlistSongs.bulkPut(
            playlistRows.map((row) => ({
                ...row,
                SongPayload: { ...row.SongPayload, ...patch },
            })),
        );
    }
};

interface OpHandler<TArgs, TSnapshot> {
    apply: (db: LibraryCacheDb, args: TArgs) => Promise<TSnapshot>;
    invalidate: (args: TArgs) => void;
    remote: (args: TArgs) => Promise<unknown>;
    rollback: (db: LibraryCacheDb, snapshot: TSnapshot) => Promise<void>;
}

// All op handlers accept the existing controller-style args (e.g.
// FavoriteArgs, SetRatingArgs). The queue stores them as `unknown` and we
// type-narrow inside each handler — callers MUST hand in the matching
// shape for the op they're enqueueing.

// ---------------------------------------------------------------------------
// Favorite helpers
// ---------------------------------------------------------------------------

const favoriteIds = (args: FavoriteArgs): string[] =>
    Array.isArray(args.query.id) ? args.query.id : [args.query.id];

const applyFavorite = async (
    db: LibraryCacheDb,
    args: FavoriteArgs,
    nextValue: boolean,
): Promise<FavoriteSnapshot> => {
    const kind = cachedKindFromLibraryItem(args.query.type);
    const rows: FavoriteRowSnapshot[] = [];
    if (!kind) {
        return { rows };
    }
    const ids = favoriteIds(args);
    const now = Date.now();
    const entities: EntityPayloadSnapshot[] = [];

    for (const id of ids) {
        const key: [string, string] = [id, kind];
        const prev = await db.favorites.get(key);
        if (prev) {
            rows.push({ kind: 'restore', row: prev });
            await db.favorites.put({ ...prev, __cachedAt: now, IsFavorite: nextValue });
        } else {
            rows.push({ key, kind: 'delete' });
            await db.favorites.put({
                __cachedAt: now,
                IsFavorite: nextValue,
                ItemId: id,
                ItemType: kind,
                LastPlayedDate: undefined,
                PlayCount: 0,
                Rating: undefined,
            });
        }
        // Also patch the entity Payload so cache-served list rows reflect it.
        await patchCachedEntityPayload(db, kind, id, { userFavorite: nextValue }, entities);
    }

    return { entities, rows };
};

const rollbackFavorite = async (db: LibraryCacheDb, snapshot: FavoriteSnapshot): Promise<void> => {
    for (const entry of snapshot.rows) {
        if (entry.kind === 'restore') {
            await db.favorites.put(entry.row);
        } else {
            await db.favorites.delete(entry.key);
        }
    }
    // Restore any entity Payloads we patched (favorite/rating), so a failed
    // remote leaves the cached list rows exactly as they were.
    for (const entity of snapshot.entities ?? []) {
        await putEntityRow(db, entity);
    }
};

// The rows of infinite lists and the queue only change through this event, and
// the mutation's own onError is long past when the worker rolls back.
const announceRestoredFavorite = async (
    db: LibraryCacheDb,
    { args, op, snapshot }: MutationRow,
): Promise<void> => {
    if (op !== 'createFavorite' && op !== 'deleteFavorite') return;
    const { apiClientProps, query } = args as FavoriteArgs;

    // A later change to the same item is still queued: that one is on screen.
    const queued = await db.mutationQueue.where('status').equals('pending').toArray();
    const changedAgain = new Set(
        queued
            .filter(
                (row) =>
                    (row.op === 'createFavorite' || row.op === 'deleteFavorite') &&
                    cachedKindFromLibraryItem((row.args as FavoriteArgs).query.type) ===
                        cachedKindFromLibraryItem(query.type),
            )
            .flatMap((row) => favoriteIds(row.args as FavoriteArgs)),
    );

    // Some of the items may have had the requested value before the change.
    const items = (snapshot as FavoriteSnapshot).rows.map((entry) =>
        entry.kind === 'restore'
            ? { favorite: entry.row.IsFavorite, id: entry.row.ItemId }
            : { favorite: op === 'deleteFavorite', id: entry.key[0] },
    );
    for (const favorite of [true, false]) {
        const ids = items
            .filter((item) => item.favorite === favorite && !changedAgain.has(item.id))
            .map((item) => item.id);
        if (ids.length === 0) continue;
        eventEmitter.emit('USER_FAVORITE', {
            favorite,
            id: ids,
            itemType: query.type,
            serverId: apiClientProps.serverId,
        });
    }
};

const invalidateFavoriteScopes = (args: FavoriteArgs): void => {
    const serverId = args.apiClientProps.serverId;
    const ids = favoriteIds(args);
    switch (args.query.type) {
        case LibraryItem.ALBUM: {
            queryClient.invalidateQueries({
                exact: false,
                queryKey: queryKeys.albums.root(serverId),
            });
            // Drop the sorted-LRU so a FAVORITED-sorted or favourite-filtered
            // list recomputes its ORDER/membership on the next read — the
            // react-query invalidate alone re-enters the grid resolver, which
            // would otherwise serve the previously-computed (stale-order) list
            // since a user-data toggle doesn't advance the row change-stamp.
            // The rows themselves are current: putEntityRow patched them.
            markSortedDirty('albums');
            break;
        }
        case LibraryItem.ALBUM_ARTIST:
        case LibraryItem.ARTIST: {
            queryClient.invalidateQueries({
                exact: false,
                queryKey: queryKeys.albumArtists.root(serverId),
            });
            queryClient.invalidateQueries({
                exact: false,
                queryKey: queryKeys.artists.root(serverId),
            });
            markSortedDirty('artists');
            markSortedDirty('albumArtists');
            break;
        }
        case LibraryItem.PLAYLIST: {
            queryClient.invalidateQueries({
                exact: false,
                queryKey: queryKeys.playlists.root(serverId),
            });
            break;
        }
        case LibraryItem.PLAYLIST_SONG:
        case LibraryItem.QUEUE_SONG:
        case LibraryItem.SONG: {
            queryClient.invalidateQueries({
                exact: false,
                queryKey: queryKeys.songs.root(serverId),
            });
            queryClient.invalidateQueries({
                exact: false,
                queryKey: queryKeys.albumArtists.favoriteSongs(serverId),
            });
            markSortedDirty('songs');
            break;
        }
        default:
            break;
    }
    // Also invalidate per-ID detail queries so any open detail screen refreshes.
    for (const id of ids) {
        switch (args.query.type) {
            case LibraryItem.ALBUM:
                queryClient.invalidateQueries({
                    exact: false,
                    queryKey: queryKeys.albums.detail(serverId, { id }),
                });
                break;
            case LibraryItem.ALBUM_ARTIST:
            case LibraryItem.ARTIST:
                queryClient.invalidateQueries({
                    exact: false,
                    queryKey: queryKeys.albumArtists.detail(serverId, { id }),
                });
                break;
            case LibraryItem.PLAYLIST:
                queryClient.invalidateQueries({
                    exact: false,
                    queryKey: queryKeys.playlists.detail(serverId, id),
                });
                break;
            case LibraryItem.PLAYLIST_SONG:
            case LibraryItem.QUEUE_SONG:
            case LibraryItem.SONG:
                queryClient.invalidateQueries({
                    exact: false,
                    queryKey: queryKeys.songs.detail(serverId, { id }),
                });
                break;
            default:
                break;
        }
    }
};

// ---------------------------------------------------------------------------
// Op handlers
// ---------------------------------------------------------------------------

const createFavoriteHandler: OpHandler<FavoriteArgs, FavoriteSnapshot> = {
    apply: (db, args) => applyFavorite(db, args, true),
    invalidate: invalidateFavoriteScopes,
    remote: (args) => controller.createFavorite(args),
    rollback: rollbackFavorite,
};

const deleteFavoriteHandler: OpHandler<FavoriteArgs, FavoriteSnapshot> = {
    apply: (db, args) => applyFavorite(db, args, false),
    invalidate: invalidateFavoriteScopes,
    remote: (args) => controller.deleteFavorite(args),
    rollback: rollbackFavorite,
};

const setRatingHandler: OpHandler<SetRatingArgs, FavoriteSnapshot> = {
    apply: async (db, args) => {
        const kind = cachedKindFromLibraryItem(args.query.type);
        const rows: FavoriteRowSnapshot[] = [];
        if (!kind) {
            return { rows };
        }
        const ids = Array.isArray(args.query.id) ? args.query.id : [args.query.id];
        const now = Date.now();
        const entities: EntityPayloadSnapshot[] = [];
        const nextRating = args.query.rating > 0 ? args.query.rating : undefined;

        for (const id of ids) {
            const key: [string, string] = [id, kind];
            const prev = await db.favorites.get(key);
            if (prev) {
                rows.push({ kind: 'restore', row: prev });
                await db.favorites.put({
                    ...prev,
                    __cachedAt: now,
                    Rating: nextRating,
                });
            } else {
                rows.push({ key, kind: 'delete' });
                await db.favorites.put({
                    __cachedAt: now,
                    IsFavorite: false,
                    ItemId: id,
                    ItemType: kind,
                    LastPlayedDate: undefined,
                    PlayCount: 0,
                    Rating: nextRating,
                });
            }
            // Also patch the entity Payload so cache-served list rows reflect
            // the new rating (domain userRating is `null` when cleared).
            await patchCachedEntityPayload(
                db,
                kind,
                id,
                { userRating: nextRating ?? null },
                entities,
            );
        }

        return { entities, rows };
    },
    invalidate: (args) => {
        // SetRatingArgs has the same shape as FavoriteArgs for the scopes we care about.
        invalidateFavoriteScopes(args as unknown as FavoriteArgs);
    },
    remote: (args) => {
        const fn = controller.setRating;
        if (!fn) {
            throw new Error('setRating is not supported by the active server');
        }
        return fn(args);
    },
    rollback: rollbackFavorite,
};

const incrementPlayCountHandler: OpHandler<ScrobbleArgs, FavoriteSnapshot> = {
    apply: async (db, args) => {
        const rows: FavoriteRowSnapshot[] = [];
        const id = args.query.id;
        const key: [string, string] = [id, 'Song'];
        const prev = await db.favorites.get(key);
        const now = Date.now();
        if (prev) {
            rows.push({ kind: 'restore', row: prev });
            await db.favorites.put({
                ...prev,
                __cachedAt: now,
                LastPlayedDate: new Date().toISOString(),
                PlayCount: (prev.PlayCount ?? 0) + 1,
            });
        } else {
            rows.push({ key, kind: 'delete' });
            await db.favorites.put({
                __cachedAt: now,
                IsFavorite: false,
                ItemId: id,
                ItemType: 'Song',
                LastPlayedDate: new Date().toISOString(),
                PlayCount: 1,
                Rating: undefined,
            });
        }
        // Bug 5 — we deliberately do NOT bump `db.songs[id].Payload.playCount`
        // here. The `rollback` (shared with the favorites handlers) only knows
        // how to restore favorite rows; if we also mutated the song row and
        // the remote later hard-failed, the song's playCount/lastPlayedAt
        // would stay incremented while the favorite row got rolled back. The
        // next conflict refetch or scheduled sweep will reconcile the song
        // row from the server anyway, so skipping the optimistic song bump
        // is correct and avoids divergent state.
        console.info('[mutations] incrementPlayCount applied (favorites-only optimistic)', { id });
        return { rows };
    },
    invalidate: (args) => {
        const serverId = args.apiClientProps.serverId;
        queryClient.invalidateQueries({ exact: false, queryKey: queryKeys.songs.root(serverId) });
    },
    remote: (args) => controller.scrobble(args),
    rollback: rollbackFavorite,
};

// Cast through unknown — the queue stores args as `unknown` and we
// type-narrow at each handler boundary; the runtime contract is enforced
// by the caller passing the matching shape for the op.
const handlers: Record<MutationOp, OpHandler<any, any>> = {
    createFavorite: createFavoriteHandler,
    deleteFavorite: deleteFavoriteHandler,
    incrementPlayCount: incrementPlayCountHandler,
    setRating: setRatingHandler,
};

// Exposed for unit tests that exercise the optimistic apply/rollback in
// isolation (without the queue worker, which would fire real remote calls).
export const __testHandlers = handlers;

// ---------------------------------------------------------------------------
// Conflict resolution — refetch + patch the affected cache entries.
// ---------------------------------------------------------------------------

const refetchFavoriteEntity = async (
    db: LibraryCacheDb,
    args: FavoriteArgs | SetRatingArgs,
): Promise<void> => {
    const serverId = args.apiClientProps.serverId;
    const ids = Array.isArray(args.query.id) ? args.query.id : [args.query.id];
    const kind = cachedKindFromLibraryItem(args.query.type);
    if (!kind) {
        return;
    }

    for (const id of ids) {
        try {
            const now = Date.now();
            if (kind === 'Album') {
                const album = await controller.getAlbumDetail({
                    apiClientProps: { serverId },
                    query: { id },
                });
                if (album) {
                    await db.favorites.put({
                        __cachedAt: now,
                        IsFavorite: album.userFavorite,
                        ItemId: id,
                        ItemType: 'Album',
                        LastPlayedDate: album.lastPlayedAt ?? undefined,
                        PlayCount: album.playCount ?? 0,
                        Rating: album.userRating ?? undefined,
                    });
                    const cached = await db.albums.get(id);
                    if (cached) {
                        await putEntityRow(db, {
                            row: { ...cached, __cachedAt: now, Payload: album },
                            table: 'albums',
                        });
                    }
                }
            } else if (kind === 'AlbumArtist') {
                const artist = await controller.getAlbumArtistDetail({
                    apiClientProps: { serverId },
                    query: { id },
                });
                if (artist) {
                    await db.favorites.put({
                        __cachedAt: now,
                        IsFavorite: artist.userFavorite,
                        ItemId: id,
                        ItemType: kind,
                        LastPlayedDate: artist.lastPlayedAt ?? undefined,
                        PlayCount: artist.playCount ?? 0,
                        Rating: artist.userRating ?? undefined,
                    });
                    const cached = await db.artists.get(id);
                    if (cached) {
                        await putEntityRow(db, {
                            row: { ...cached, __cachedAt: now, Payload: artist },
                            table: 'artists',
                        });
                    }
                }
            } else if (kind === 'Song') {
                const song = await controller.getSongDetail({
                    apiClientProps: { serverId },
                    query: { id },
                });
                if (song) {
                    await db.favorites.put({
                        __cachedAt: now,
                        IsFavorite: song.userFavorite,
                        ItemId: id,
                        ItemType: 'Song',
                        LastPlayedDate: song.lastPlayedAt ?? undefined,
                        PlayCount: song.playCount ?? 0,
                        Rating: song.userRating ?? undefined,
                    });
                    const cached = await db.songs.get(id);
                    if (cached) {
                        await putEntityRow(db, {
                            row: {
                                ...cached,
                                __cachedAt: now,
                                OwnCoverId: songOwnCoverId(song),
                                Payload: song,
                            },
                            table: 'songs',
                        });
                    }
                }
            } else if (kind === 'Playlist') {
                const playlist = await controller.getPlaylistDetail({
                    apiClientProps: { serverId },
                    query: { id },
                });
                if (playlist) {
                    await db.playlists.put(toCachedPlaylistRow(playlist));
                }
            }
        } catch (refetchErr) {
            console.error('[mutations] 409 refetch failed', {
                error: String(refetchErr),
                id,
                kind,
            });
        }
    }
};

const handleConflict = async (db: LibraryCacheDb, op: MutationOp, args: unknown): Promise<void> => {
    try {
        if (op === 'incrementPlayCount') {
            const a = args as ScrobbleArgs;
            // Treat the scrobbled item as a song for favorite-table purposes.
            await refetchFavoriteEntity(db, {
                apiClientProps: a.apiClientProps,
                query: { id: [a.query.id], type: LibraryItem.SONG },
            } as FavoriteArgs);
        } else {
            await refetchFavoriteEntity(db, args as FavoriteArgs | SetRatingArgs);
        }
    } catch (err) {
        console.error('[mutations] conflict refetch failed', { error: String(err), op });
    }

    // Backstop: also invalidate so any visible react-query view re-pulls.
    try {
        const handler = handlers[op];
        handler.invalidate(args);
    } catch (err) {
        console.error('[mutations] conflict invalidate failed', { error: String(err), op });
    }
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * React Query network mode for mutations that go through enqueueMutation. The
 * queue (Jellyfin only) must receive the change while offline, or it lives in
 * memory and dies with the app. Other servers are called directly, so their
 * mutations keep waiting for the connection.
 */
export const useQueuedMutationNetworkMode = (): 'always' | 'online' =>
    useAuthStore((state) => state.currentServer?.type === ServerType.JELLYFIN)
        ? 'always'
        : 'online';

export const enqueueMutation = async (op: MutationOp, args: unknown): Promise<void> => {
    const db = getActiveCacheDb();
    if (!db) {
        console.info('[mutations] no active db — calling remote directly', { op });
        await handlers[op].remote(args);
        // Without the cache layer there's no optimistic patch driving
        // react-query refetches. Mirror the post-success path's
        // invalidate so views (favorite hearts, playlist lists, …)
        // refresh against the live server response.
        try {
            handlers[op].invalidate(args);
        } catch (invErr) {
            console.error('[mutations] direct-remote invalidate failed', {
                error: String(invErr),
                op,
            });
        }
        return;
    }

    const userId = useAuthStore.getState().currentServer?.userId ?? '';
    // The queue can hold songs of another server. Their change is delivered from
    // here too, but this database has no rows for them.
    const isOwn = getActiveCacheDbFor((args as FavoriteArgs).apiClientProps.serverId) === db;
    const snapshot = isOwn ? await handlers[op].apply(db, args) : { rows: [] };

    const row: MutationRow = {
        args,
        attempts: 0,
        createdAt: Date.now(),
        id: nanoid(),
        idempotencyKey: idempotencyKey(op, args, userId),
        lastError: undefined,
        op,
        snapshot,
        status: 'pending',
    };

    await db.mutationQueue.put(row);
    handlers[op].invalidate(args);
    await setPendingCount();

    console.info('[mutations] enqueued', {
        id: row.id,
        idempotencyKey: row.idempotencyKey,
        op,
    });

    void startWorker();
};

let workerRunning = false;

export const startWorker = async (): Promise<void> => {
    if (workerRunning) {
        return;
    }
    workerRunning = true;
    try {
        // Bug 4 — recover any rows stuck in `in_progress` from a previous
        // session that crashed between `update(id, { status: 'in_progress' })`
        // and the success/failure branch. Without this, those rows are
        // silently skipped forever because the drain loop only picks
        // `status === 'pending'`. Requeue them so the loop below grabs them
        // via the normal pending path.
        {
            const db = getActiveCacheDb();
            if (db) {
                const orphaned = await db.mutationQueue
                    .where('status')
                    .equals('in_progress')
                    .toArray();
                if (orphaned.length > 0) {
                    console.info('[mutations] requeuing orphaned in-progress rows', {
                        count: orphaned.length,
                    });
                    await db.mutationQueue.bulkPut(
                        orphaned.map((row) => ({ ...row, status: 'pending' as const })),
                    );
                }
            }
        }

        for (;;) {
            const db = getActiveCacheDb();
            if (!db) {
                console.info(
                    '[mutations] worker stopping — no active cache DB (subsystem disabled or server switched)',
                );
                break;
            }

            // Wait for the reconnect listener below. Keep the check and the break
            // synchronous, so a reconnect can't fall between them.
            if (!getIsOnline()) {
                console.info('[mutations] worker parked - offline');
                break;
            }

            // FIFO over pending rows.
            const next = await db.mutationQueue
                .where('status')
                .equals('pending')
                .sortBy('createdAt')
                .then((rows) => rows[0]);

            if (!next) {
                break;
            }

            const attempt = next.attempts + 1;
            await db.mutationQueue.update(next.id, { status: 'in_progress' });
            console.info('[mutations] running', { attempt, id: next.id, op: next.op });

            try {
                await handlers[next.op].remote(next.args);
                await db.mutationQueue.delete(next.id);
                console.info('[mutations] success', { id: next.id, op: next.op });
            } catch (err) {
                // A timeout marks the server unreachable. If it does answer, this
                // request is the problem, so its attempts must count.
                if (isRetryable(err) && !getIsOnline()) await probeReachability();

                if (isConflict(err)) {
                    console.warn('[mutations] conflict — refetching and dropping queue row', {
                        error: String(err),
                        id: next.id,
                        op: next.op,
                    });
                    await db.mutationQueue.delete(next.id);
                    await handleConflict(db, next.op, next.args);
                } else if (httpStatusOf(err) === 401) {
                    // The session expired. Keep the change for the next sign-in.
                    console.warn('[mutations] not signed in - keeping queued changes', {
                        id: next.id,
                        op: next.op,
                    });
                    await db.mutationQueue.update(next.id, {
                        lastError: String(err),
                        status: 'pending',
                    });
                    break;
                } else if (isRetryable(err) && !getIsOnline()) {
                    // No attempt used up: the loop parks until the reconnect.
                    await db.mutationQueue.update(next.id, {
                        lastError: String(err),
                        status: 'pending',
                    });
                } else if (isRetryable(err)) {
                    const attempts = next.attempts + 1;
                    const isPlay = next.op === 'incrementPlayCount';
                    const maxAttempts =
                        isPlay && httpStatusOf(err) === undefined
                            ? MAX_UNANSWERED_PLAY_ATTEMPTS
                            : MAX_ATTEMPTS;
                    if (attempts >= maxAttempts) {
                        // Exhausted retries against a (likely) dead server. Treat
                        // this exactly like the hard-failure path below — roll
                        // back the optimistic patch, mark the row `failed` so
                        // the dashboard can surface it, and emit a single
                        // throttled toast instead of nagging per-row.
                        console.error('[mutations] giving up after max retries', {
                            attempts,
                            error: String(err),
                            id: next.id,
                            op: next.op,
                        });
                        try {
                            await handlers[next.op].rollback(db, next.snapshot);
                            await announceRestoredFavorite(db, next);
                        } catch (rbErr) {
                            console.error('[mutations] rollback failed', {
                                error: String(rbErr),
                                id: next.id,
                                op: next.op,
                            });
                        }
                        await db.mutationQueue.update(next.id, {
                            attempts,
                            lastError: String(err),
                            status: 'failed',
                        });
                        try {
                            handlers[next.op].invalidate(next.args);
                        } catch (invErr) {
                            console.error('[mutations] post-failure invalidate failed', {
                                error: String(invErr),
                                id: next.id,
                                op: next.op,
                            });
                        }
                        // A play is reported in the background, not a change the user made.
                        if (!isPlay) maybeNotifyGaveUp();
                    } else {
                        console.warn('[mutations] retryable error', {
                            attempts,
                            error: String(err),
                            id: next.id,
                            op: next.op,
                        });
                        await db.mutationQueue.update(next.id, {
                            attempts,
                            lastError: String(err),
                            status: 'pending',
                        });
                        // Wake immediately if connectivity returns mid-backoff.
                        await backoffSleep(jitteredBackoffMs(attempts));
                    }
                } else {
                    console.error('[mutations] hard failure — rolling back', {
                        error: String(err),
                        id: next.id,
                        op: next.op,
                    });
                    try {
                        await handlers[next.op].rollback(db, next.snapshot);
                        await announceRestoredFavorite(db, next);
                    } catch (rbErr) {
                        console.error('[mutations] rollback failed', {
                            error: String(rbErr),
                            id: next.id,
                            op: next.op,
                        });
                    }
                    await db.mutationQueue.update(next.id, {
                        lastError: String(err),
                        status: 'failed',
                    });
                    try {
                        handlers[next.op].invalidate(next.args);
                    } catch (invErr) {
                        console.error('[mutations] post-failure invalidate failed', {
                            error: String(invErr),
                            id: next.id,
                            op: next.op,
                        });
                    }
                    if (next.op !== 'incrementPlayCount') {
                        toast.error({
                            message: `Couldn't save your change (${next.op}). It has been rolled back.`,
                        });
                    }
                }
            }

            await setPendingCount();
        }
    } finally {
        workerRunning = false;
    }
    await setPendingCount();
};

// Drain the queue the moment connectivity returns instead of waiting for the
// next enqueueMutation or app restart. startWorker's `workerRunning` guard
// makes concurrent kicks (e.g. flapping wifi) safe no-ops.
if (typeof window !== 'undefined') {
    window.addEventListener(CONNECTIVITY_EVENT, (e: Event) => {
        const detail = (e as CustomEvent<{ online?: boolean }>).detail;
        if (detail?.online) {
            console.info('[net] reconnect — kicking mutation worker');
            void startWorker();
        }
    });
}
