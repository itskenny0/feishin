import type { EntityTable, Table } from 'dexie';

import Dexie from 'dexie';

import type {
    CachedAlbum,
    CachedArtist,
    CachedFavorite,
    CachedGenre,
    CachedLyrics,
    CachedMediaBlob,
    CachedPlaylist,
    CachedPlaylistSong,
    CachedSong,
    CachedThumbnail,
    CachedTrackmap,
    EntityType,
    MutationRow,
    OfflineTargetRow,
    SyncMetaRow,
} from './types';

import { isCacheAvailable } from './capability';

import { useAuthStore } from '/@/renderer/store/auth.store';

type Key = `${string}:${string}`;

// syncMeta key of the one-shot in library-resync-once.ts. Change the suffix to
// make every install re-sync once more. Rows of earlier flags stay in syncMeta,
// so readers match on the prefix.
export const LIBRARY_RESYNC_PREFIX = 'libraryResync_';
export const LIBRARY_RESYNC_FLAG = `${LIBRARY_RESYNC_PREFIX}2026_12_v1`;

export const libraryResyncDoneRow = (): SyncMetaRow => ({
    EntityType: LIBRARY_RESYNC_FLAG as EntityType,
    hydrationState: 'none',
    lastFullSyncAt: undefined,
    lastSweepAt: undefined,
    nextStartIndex: undefined,
    pausedUntil: undefined,
    totalCount: undefined,
});

// Lifecycle ---------------------------------------------------------------

export class LibraryCacheDb extends Dexie {
    albums!: EntityTable<CachedAlbum, 'Id'>;
    artists!: EntityTable<CachedArtist, 'Id'>;
    // Compound-key tables use Dexie's lower-level Table<T, K> type because
    // EntityTable<T, K> requires K to be a single string-literal field name.
    favorites!: Table<CachedFavorite, [string, string]>;
    genres!: EntityTable<CachedGenre, 'Id'>;
    lyrics!: EntityTable<CachedLyrics, 'SongId'>;
    // Offline-media audio blob store. Keyed by `${serverId}:${songId}` so a
    // single Dexie DB (already per server+user) can still namespace cleanly.
    mediaBlobs!: EntityTable<CachedMediaBlob, 'Key'>;
    mutationQueue!: EntityTable<MutationRow, 'id'>;
    // Entities the user has marked for offline download (albums / playlists /
    // artists / genres / individual songs).
    offlineTargets!: EntityTable<OfflineTargetRow, 'Key'>;
    playlists!: EntityTable<CachedPlaylist, 'Id'>;
    playlistSongs!: Table<CachedPlaylistSong, [string, number]>;
    songs!: EntityTable<CachedSong, 'Id'>;
    syncMeta!: EntityTable<SyncMetaRow, 'EntityType'>;
    // Compound `[ItemId+Variant]` primary key (schema v11) — one row per
    // (item, surface bucket). Uses the lower-level Table<T, K> type because
    // EntityTable<T, K> only supports a single string-literal key field.
    thumbnails!: Table<CachedThumbnail, [string, string]>;
    // Lazily-generated trackmap spectrum analyses. Compound primary key
    // `[SongId+Sensitivity+Version]` (see CachedTrackmap). Never populated by
    // the sync sweep — written only on first play/visualise of a song.
    trackmaps!: Table<CachedTrackmap, [string, number, number]>;

    constructor(name: string) {
        super(name);

        this.version(1).stores({
            albums: 'Id, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: '[ItemId+Size], LastUsed, ByteSize, __cachedAt',
        });

        // v2: additive — adds the `genres` store. Every existing v1 store is
        // re-declared identically so Dexie performs zero row-copy work. Rows
        // already persisted in v1 carry through to v2 untouched.
        this.version(2).stores({
            albums: 'Id, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: '[ItemId+Size], LastUsed, ByteSize, __cachedAt',
        });

        // v3: additive — indexes `MissAt` on the thumbnails table so we
        // can age negative-cache rows out of the table without a full
        // scan. Every existing v2 store is re-declared identically;
        // rows persisted in v2 carry through untouched. No row-copy
        // work runs because `MissAt` is a new optional field that
        // simply doesn't exist on the prior rows.
        this.version(3).stores({
            albums: 'Id, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: '[ItemId+Size], LastUsed, ByteSize, MissAt, __cachedAt',
        });

        // v4: thumbnails table is rekeyed from the compound `[ItemId+Size]`
        // to a single `ItemId` primary key. The cache now stores one blob
        // per item at MAX_CACHE_SIZE (see images.ts) and lets the browser
        // downscale for smaller display surfaces — this cuts the sweep
        // queue and Jellyfin-side resize cost by 5x. The .upgrade()
        // callback explicitly clears the existing thumbnails table so
        // Dexie doesn't try to migrate compound-keyed rows into a single-
        // keyed schema (which would either silently fail or get stuck
        // mid-transaction, leaving `getActiveCacheDb()` permanently
        // undefined and the dashboard reset buttons inoperable).
        this.version(4)
            .stores({
                albums: 'Id, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, __cachedAt',
                artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
                favorites:
                    '[ItemId+ItemType], IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
                genres: 'Id, SortName, Name, __cachedAt',
                lyrics: 'SongId, __cachedAt',
                mutationQueue: 'id, status, createdAt, idempotencyKey',
                playlists: 'Id, SortName, DateLastSaved, __cachedAt',
                playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
                songs: 'Id, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
                syncMeta: 'EntityType',
                thumbnails: 'ItemId, LastUsed, ByteSize, MissAt, __cachedAt',
            })
            .upgrade(async (tx) => {
                try {
                    await tx.table('thumbnails').clear();
                } catch (err) {
                    console.warn('[cache] v4 upgrade: thumbnails.clear failed', err);
                }
                // Also drop the thumbnails sync-meta row so the next
                // launch doesn't see hydrationState: 'full' against an
                // empty table and skip the re-sync. Without this the
                // thumbnails table stays empty until the daily auto
                // resync fires.
                try {
                    await tx.table('syncMeta').delete('thumbnails');
                } catch (err) {
                    console.warn('[cache] v4 upgrade: syncMeta.delete(thumbnails) failed', err);
                }
            });

        // v5: add standalone `AlbumId` index to songs so `where('AlbumId').equals()`
        // works without Dexie throwing "Index not found". Previously AlbumId only
        // appeared in compound indexes ([AlbumId+ParentIndexNumber+IndexNumber] and
        // [AlbumId+IndexNumber]), which are not addressable via a single-field where().
        // No row-copy work — this is a purely additive index.
        this.version(5).stores({
            albums: 'Id, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: 'ItemId, LastUsed, ByteSize, MissAt, __cachedAt',
        });

        // v6: add standalone `AlbumArtistId` index to albums so `where('AlbumArtistId').equals()`
        // works when loading an artist's album list. Previously AlbumArtistId only appeared in
        // the compound index [AlbumArtistId+SortName], which Dexie cannot address as a standalone
        // field — it throws SchemaError caught silently, causing artist-album pages to always
        // fetch from the network instead of cache. Purely additive; no row-copy work.
        this.version(6).stores({
            albums: 'Id, AlbumArtistId, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: 'ItemId, LastUsed, ByteSize, MissAt, __cachedAt',
        });

        // v7: add multi-entry `*GenreIds` index to albums so the featured-genres
        // home-page tiles can look up a genre-matching album with an O(log n) index
        // scan instead of a full db.albums.toArray() + JavaScript find(). The `*`
        // prefix tells Dexie to index each element of the string[] array separately.
        // Purely additive; existing rows get an empty [] for GenreIds and are never
        // matched by the genre query — they become correct once the next sweep/write
        // populates the field.
        this.version(7).stores({
            albums: 'Id, AlbumArtistId, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, *GenreIds, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: 'ItemId, LastUsed, ByteSize, MissAt, __cachedAt',
        });

        // v8: add standalone `ItemType` index to favorites so
        // `where('ItemType').equals('Album')` runs as an O(log n) index
        // scan. Previously ItemType only existed in the compound primary
        // key `[ItemId+ItemType]`, which Dexie cannot address as a
        // standalone field — every list query that filtered by favorite
        // fell back to `.filter()` (a full JS-side row walk). On a 50k
        // library with thousands of favorites that's the second-largest
        // per-list cost after the table-scan. Purely additive; existing
        // rows already carry ItemType so the index populates immediately
        // without a row-copy migration.
        this.version(8).stores({
            albums: 'Id, AlbumArtistId, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, *GenreIds, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], ItemType, IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: 'ItemId, LastUsed, ByteSize, MissAt, __cachedAt',
        });

        // v9: additive — adds the offline-media audio layer. Two new stores:
        //
        //  - `mediaBlobs`: the downloaded audio blobs. Primary key `Key` is
        //    `${serverId}:${songId}`. `SongId` is indexed for a direct
        //    has()/get() by song id (the playback substitution path), the
        //    multi-entry `*EntityKeys` index lets us list/evict every blob
        //    belonging to an offline target (an album / playlist / artist /
        //    genre may share songs, so a blob can belong to several targets),
        //    and `ByteSize` is indexed so totalBytes() can sum without a full
        //    structured-clone of every blob row.
        //  - `offlineTargets`: the user's offline wishlist. Primary key `Key`
        //    is `${serverId}:${entityType}:${entityId}`. `EntityType` and
        //    `Status` are indexed for the settings list.
        //
        // Every existing v8 store is re-declared identically so Dexie performs
        // zero row-copy work; the two new tables start empty.
        this.version(9).stores({
            albums: 'Id, AlbumArtistId, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, *GenreIds, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], ItemType, IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mediaBlobs: 'Key, SongId, *EntityKeys, ByteSize, DownloadedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            offlineTargets: 'Key, EntityType, Status, AddedAt',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: 'ItemId, LastUsed, ByteSize, MissAt, __cachedAt',
        });

        // v10: additive — adds the `trackmaps` store for the lazily-generated
        // spectrum analyses. Compound primary key `[SongId+Sensitivity+Version]`
        // so multiple sensitivity settings coexist and a TRACKMAP_DATA_VERSION
        // bump turns every prior row into a natural cache miss (forcing
        // re-analysis with the new algorithm rather than serving a stale blob).
        // `SongId` is indexed for a direct lookup/delete by song, `LastUsed`
        // powers the LRU eviction pass, and `ByteSize` lets the eviction pass
        // sum sizes via the index keys without materialising every Bins buffer.
        // CRITICAL: this table is NEVER written by the library sync sweep — it
        // is populated only when a song is actually played/visualised. Every
        // existing v9 store is re-declared identically so Dexie performs zero
        // row-copy work; the new table starts empty.
        this.version(10).stores({
            albums: 'Id, AlbumArtistId, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, *GenreIds, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], ItemType, IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mediaBlobs: 'Key, SongId, *EntityKeys, ByteSize, DownloadedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            offlineTargets: 'Key, EntityType, Status, AddedAt',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: 'ItemId, LastUsed, ByteSize, MissAt, __cachedAt',
            trackmaps: '[SongId+Sensitivity+Version], SongId, LastUsed, ByteSize, __cachedAt',
        });

        // v11: re-unify the `thumbnails` table back to the compound
        // `[ItemId+Variant]` primary key (reversing the v4 single-blob
        // collapse). The artwork-variant cache now stores one blob per
        // (item, surface bucket) — `table`/`itemCard`/`sidebar`/`header`/
        // `fullScreen` — so dense lists/grids read a small pre-downscaled
        // cover instead of decoding the full-res original. `ItemId` is kept
        // as a standalone index so the resolver can enumerate every cached
        // variant of one item (for nearest-larger fallback) without scanning.
        //
        // Dexie cannot change a table's primary key in a single version
        // ("Not yet support for changing primary key"), so the rekey is done
        // as a delete-then-recreate across two version steps:
        //   - v11 deletes the single-keyed `thumbnails` table (`null`) and
        //     drops the thumbnails `syncMeta` marker so the next launch
        //     doesn't see hydrationState:'full' against an empty table and
        //     skip the re-sweep;
        //   - v12 recreates the table under the compound `[ItemId+Variant]`
        //     key.
        // The thumbnail cache is fully rebuildable from the server, so
        // clearing it (rather than a row-by-row remap of single-keyed rows
        // into a compound-keyed schema) is the safe path — covers re-download
        // lazily on view in the meantime. Every other store is re-declared
        // identically (zero row-copy work).
        this.version(11)
            .stores({
                albums: 'Id, AlbumArtistId, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, *GenreIds, __cachedAt',
                artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
                favorites:
                    '[ItemId+ItemType], ItemType, IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
                genres: 'Id, SortName, Name, __cachedAt',
                lyrics: 'SongId, __cachedAt',
                mediaBlobs: 'Key, SongId, *EntityKeys, ByteSize, DownloadedAt',
                mutationQueue: 'id, status, createdAt, idempotencyKey',
                offlineTargets: 'Key, EntityType, Status, AddedAt',
                playlists: 'Id, SortName, DateLastSaved, __cachedAt',
                playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
                songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
                syncMeta: 'EntityType',
                // Dropped here; recreated with the compound key in v12.
                thumbnails: null,
                trackmaps: '[SongId+Sensitivity+Version], SongId, LastUsed, ByteSize, __cachedAt',
            })
            .upgrade(async (tx) => {
                let cleared = 0;
                try {
                    cleared = await tx.table('thumbnails').count();
                } catch {
                    /* table may already be gone in this transaction */
                }
                try {
                    await tx.table('syncMeta').delete('thumbnails');
                } catch (err) {
                    console.warn('[cache] v11 upgrade: syncMeta.delete(thumbnails) failed', err);
                }
                console.info(
                    `[cache] thumbnails v11: rekeyed to [ItemId+Variant], cleared ${cleared} rows`,
                );
            });

        // v12: recreate `thumbnails` under the compound `[ItemId+Variant]`
        // primary key the v11 delete made room for. The `Variant` bucket
        // (not `Size`) is part of the key, so one item holds one row per
        // enabled surface. Every other store is re-declared identically.
        this.version(12).stores({
            albums: 'Id, AlbumArtistId, [AlbumArtistId+SortName], DateLastSaved, SortName, ProductionYear, *GenreIds, __cachedAt',
            artists: 'Id, SortName, Name, DateLastSaved, Kind, __cachedAt',
            favorites:
                '[ItemId+ItemType], ItemType, IsFavorite, Rating, LastPlayedDate, PlayCount, __cachedAt',
            genres: 'Id, SortName, Name, __cachedAt',
            lyrics: 'SongId, __cachedAt',
            mediaBlobs: 'Key, SongId, *EntityKeys, ByteSize, DownloadedAt',
            mutationQueue: 'id, status, createdAt, idempotencyKey',
            offlineTargets: 'Key, EntityType, Status, AddedAt',
            playlists: 'Id, SortName, DateLastSaved, __cachedAt',
            playlistSongs: '[PlaylistId+ListOrder], PlaylistId, SongId, __cachedAt',
            songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt',
            syncMeta: 'EntityType',
            thumbnails: '[ItemId+Variant], ItemId, LastUsed, ByteSize, MissAt, __cachedAt',
            trackmaps: '[SongId+Sensitivity+Version], SongId, LastUsed, ByteSize, __cachedAt',
        });

        // v13: add the EnqueuedAt index to offlineTargets so the offline-download
        // manager can order its FIFO queue. Additive index only — no data
        // transform. Dexie carries every unlisted table forward unchanged; only
        // the redeclared table's full index set (old + EnqueuedAt) is restated.
        // The manager normalizes any legacy Status value on read
        // (normalizeTargetStatus), so no upgrade callback is needed.
        this.version(13).stores({
            offlineTargets: 'Key, EntityType, Status, AddedAt, EnqueuedAt',
        });

        // v14: sparse `OwnCoverId` index on songs, set only for tracks whose
        // own art is distinct from their album cover, so the thumbnail sweep
        // enumerates them key-only (no Payload deserialization). Additive
        // index, no data transform: rows written before v14 lack the field
        // until the one-shot song re-sync (lifecycle) rewrites them.
        this.version(14).stores({
            songs: 'Id, AlbumId, [AlbumId+ParentIndexNumber+IndexNumber], AlbumArtistId, DateLastSaved, [AlbumId+IndexNumber], __cachedAt, OwnCoverId',
        });

        // v15: `Kind` on artists becomes multi-entry, because one artist id can
        // be both an album artist and a song artist. Dexie rebuilds the index
        // in place; rows written before v15 hold a plain string, which a
        // multi-entry index still indexes, until the one-shot re-sync
        // (library-resync-once) rewrites them with every kind.
        this.version(15).stores({
            artists: 'Id, SortName, Name, DateLastSaved, *Kind, __cachedAt',
        });

        // Only on creation: a new database has no rows of an older version, and
        // the one-shot re-sync would restart its first sync.
        this.on('populate', (tx) => tx.table('syncMeta').add(libraryResyncDoneRow()));
    }
}
const handles = new Map<Key, LibraryCacheDb>();
let active: undefined | { db: LibraryCacheDb; key: Key };

export const dbName = (serverId: string, userId: string): string =>
    `feishin-cache:${serverId}:${userId}`;

const keyFor = (serverId: string, userId: string): Key => `${serverId}:${userId}`;

// A server switch changes the auth store first and the active DB only in the
// lifecycle effect after the next render, so `active` alone can still be the
// previous server's.
const isCurrentServerKey = (key: Key): boolean => {
    const server = useAuthStore.getState().currentServer;
    return !server || key === keyFor(server.id, server.userId ?? '');
};

/**
 * Open (or reuse) the cache DB for a (serverId, userId) pair. Returns
 * undefined if IndexedDB is unavailable on this platform. Surfaces a
 * structured error to the caller so the lifecycle can present a
 * user-actionable "reset cache" prompt when a schema upgrade fails.
 */
export interface CacheDbOpenError {
    error: Error;
    serverId: string;
    userId: string;
}

let lastOpenError: CacheDbOpenError | undefined;

export const getLastOpenError = (): CacheDbOpenError | undefined => lastOpenError;

export const clearLastOpenError = (): void => {
    lastOpenError = undefined;
};

// Bumped by every open / active-clear so an open that resolves after a newer
// request (a fast server switch, a sign-out) can't steal `active` back.
let activeSeq = 0;

export const openCacheDb = async (
    serverId: string,
    userId: string,
): Promise<LibraryCacheDb | undefined> => {
    // A reset or re-open that finishes after the user has left the server must
    // not take the new server's DB down.
    if (!isCurrentServerKey(keyFor(serverId, userId))) return undefined;
    const seq = (activeSeq += 1);
    // Readers must wait for the new server's DB instead of getting the previous one.
    if (active && active.key !== keyFor(serverId, userId)) active = undefined;
    if (!(await isCacheAvailable())) return undefined;

    const k = keyFor(serverId, userId);
    let db = handles.get(k);
    if (!db) {
        db = new LibraryCacheDb(dbName(serverId, userId));
        handles.set(k, db);
    }
    try {
        // Resolves at once when open; joins the first open when one is running.
        await db.open();
    } catch (err) {
        console.warn('[cache] openCacheDb failed', { error: err, serverId, userId });
        lastOpenError = { error: err as Error, serverId, userId };
        if (handles.get(k) === db) handles.delete(k);
        return undefined;
    }
    if (seq !== activeSeq || !isCurrentServerKey(k)) return db;
    const changed = active?.db !== db;
    active = { db, key: k };
    lastOpenError = undefined;
    resolveActiveDbWaiters(db);
    // Covers that gave up waiting for a slow open show a placeholder, and a
    // cover that is already cached gets no later write to wake it. An upgrade
    // event without a detail tells every waiting surface to resolve again.
    if (changed && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('feishin:thumbnail-upgraded'));
    }
    return db;
};

// Boot-race bridge. The lifecycle opens the active DB in an async effect
// AFTER first render, so the very first wave of image resolves (home page
// covers on a cold start) used to see `getActiveCacheDb() === undefined`
// and fall straight to the network even when every cover was cached.
// `awaitActiveCacheDb` lets the resolver wait briefly for that first open
// instead of giving up — waiters resolve the moment openCacheDb succeeds,
// or with `undefined` after the timeout (cache disabled, open failed).
let activeDbWaiters: ((db: LibraryCacheDb | undefined) => void)[] = [];

const resolveActiveDbWaiters = (db: LibraryCacheDb): void => {
    if (activeDbWaiters.length === 0) return;
    const waiters = activeDbWaiters;
    activeDbWaiters = [];
    for (const w of waiters) w(db);
};

export const awaitActiveCacheDb = async (
    timeoutMs = 2_000,
): Promise<LibraryCacheDb | undefined> => {
    const current = getActiveCacheDb();
    if (current) return current;
    return new Promise<LibraryCacheDb | undefined>((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            activeDbWaiters = activeDbWaiters.filter((w) => w !== waiter);
            resolve(undefined);
        }, timeoutMs);
        const waiter = (db: LibraryCacheDb | undefined) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(db);
        };
        activeDbWaiters.push(waiter);
    });
};

/**
 * Hard-reset the cache DB for a (serverId, userId) pair. Unlike
 * `deleteCacheDb`, this can be called even when the DB handle is
 * permanently broken (e.g. a schema upgrade failed and `active` is
 * undefined). Closes any open handle first, then issues a raw
 * `indexedDB.deleteDatabase` so the next openCacheDb starts fresh.
 */
export const resetCacheDb = async (serverId: string, userId: string): Promise<void> => {
    const k = keyFor(serverId, userId);
    const existing = handles.get(k);
    if (existing) {
        try {
            existing.close();
        } catch {
            /* swallow */
        }
        handles.delete(k);
    }
    if (active?.key === k) active = undefined;
    try {
        await Dexie.delete(dbName(serverId, userId));
    } catch (err) {
        console.warn('[cache] resetCacheDb: Dexie.delete failed', err);
        if (typeof indexedDB !== 'undefined') {
            await new Promise<void>((resolve) => {
                const req = indexedDB.deleteDatabase(dbName(serverId, userId));
                req.onsuccess = () => resolve();
                req.onerror = () => resolve();
                req.onblocked = () => resolve();
            });
        }
    }
    lastOpenError = undefined;
};

/**
 * Return the currently-active DB (i.e. the one matching the active
 * server+user). If none is active, returns undefined; callers must
 * defensively fall back to vanilla react-query in that case.
 */
export const getActiveCacheDb = (): LibraryCacheDb | undefined =>
    active && isCurrentServerKey(active.key) ? active.db : undefined;

/** The active DB, but only if it is `serverId`'s. For anything addressed to one
 *  server: its answer can arrive after a switch, and the queue can hold songs of
 *  another server. */
export const getActiveCacheDbFor = (serverId: string): LibraryCacheDb | undefined =>
    active?.key.startsWith(`${serverId}:`) ? getActiveCacheDb() : undefined;

/**
 * Close a specific DB and forget the handle. Used when the user removes
 * a server or signs out.
 */
export const closeCacheDb = async (serverId: string, userId: string): Promise<void> => {
    const k = keyFor(serverId, userId);
    const db = handles.get(k);
    if (db) {
        db.close();
        handles.delete(k);
    }
    if (active?.key === k) active = undefined;
};

/**
 * Delete the DB entirely. Used on `Clear cache → everything` and on
 * `deleteServer`. `beforeDelete` gets a usable handle first (also for a server
 * that was not opened this session) to release what its rows point to.
 */
export const deleteCacheDb = async (
    serverId: string,
    userId: string,
    beforeDelete?: (db: LibraryCacheDb) => Promise<void>,
): Promise<void> => {
    if (beforeDelete) {
        const open = handles.get(keyFor(serverId, userId));
        const db = open ?? new LibraryCacheDb(dbName(serverId, userId));
        try {
            await beforeDelete(db);
        } catch (err) {
            console.warn('[cache] deleteCacheDb: release failed', err);
        }
        if (!open) db.close();
    }
    await closeCacheDb(serverId, userId);
    await Dexie.delete(dbName(serverId, userId));
};

/**
 * Switch the active DB. Closes nothing on its own — that's the caller's
 * job via closeCacheDb if appropriate. Returns the new active DB, or
 * undefined when no serverId/userId is provided.
 */
export const setActiveCacheDb = async (
    serverId: string | undefined,
    userId: string | undefined,
): Promise<LibraryCacheDb | undefined> => {
    if (!serverId || !userId) {
        activeSeq += 1;
        active = undefined;
        return undefined;
    }
    return openCacheDb(serverId, userId);
};
