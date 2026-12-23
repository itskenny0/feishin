// Local-cache quota probing and LRU eviction.
//
// Web (PWA) and Android (Capacitor WebView) are subject to per-origin
// storage quotas, so we maintain a soft cap and evict thumbnails in
// least-recently-used order whenever the cap is exceeded. Electron
// desktop has effectively unlimited disk and is intentionally uncapped.
//
// Measuring usage walks one index entry per cached cover, so it runs rarely:
// once a while after activation, after a thumbnail sweep, and when the running
// total kept from `feishin:thumbnail-written` events says the cap is exceeded.

import isElectron from 'is-electron';

import type { BlobRef } from './backends/types';
import type { LibraryCacheDb } from './db';
import type { CachedMediaBlob, CachedThumbnail } from './types';

import { backendForRef } from './backends/active-backend';
import { refForRow } from './backends/types';
import { isAndroidNative } from './backends/volumes';
import { getActiveCacheDb } from './db';
import { clearThumbnailFileUrls, reclaimableCoverFile } from './images';
import { runWhenIdle } from './run-when-idle';
import { useCacheStore } from './store';
import { clearTrackmaps, sumTrackmapBytes } from './trackmap-cache';

import { useSettingsStore } from '/@/renderer/store';

const TWO_GB = 2 * 1024 * 1024 * 1024;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const LARGE_THUMBNAIL_ROW_WARN = 50_000;
// Free a little more than required, so a cache sitting at its cap doesn't need
// a new measurement and eviction pass after every few covers.
const EVICT_TO_RATIO = 0.95;
const EVICT_DELAY_MS = 30_000;
const UNLINK_BATCH = 32;

/**
 * Delete the backing files for filesystem-backed rows that were just dropped.
 * idb rows produce no refs here (their bytes died with the row), so this is a
 * no-op on every non-Android platform. Best-effort: a failed unlink leaks one
 * file, never blocks eviction.
 */
const reclaimFiles = async (refs: BlobRef[]): Promise<void> => {
    for (let i = 0; i < refs.length; i += UNLINK_BATCH) {
        await Promise.all(
            refs.slice(i, i + UNLINK_BATCH).map((ref) =>
                backendForRef(ref)
                    .remove(ref)
                    .catch((err) => console.warn('[cache] eviction: file unlink failed', { err })),
            ),
        );
    }
};

// Files that go away with the rows of a blob table (Android only; elsewhere the
// bytes live in the rows, and reading them all here would be a waste). Zero-byte
// rows are "no artwork" markers without a file.
const collectFileRefs = async (
    db: LibraryCacheDb,
    table: 'mediaBlobs' | 'thumbnails',
): Promise<BlobRef[]> => {
    if (!isAndroidNative()) return [];
    const refs: BlobRef[] = [];
    await db
        .table<CachedMediaBlob | CachedThumbnail>(table)
        .where('ByteSize')
        .above(0)
        .each((row) => {
            const ref = 'Variant' in row ? reclaimableCoverFile(db, row) : refForRow(row);
            if (ref?.kind === 'fs') refs.push(ref);
        });
    return refs;
};

/** Unlink the cover and offline-audio files only this DB uses, before it is deleted. */
export const reclaimDbFiles = async (db: LibraryCacheDb): Promise<void> => {
    if (!isAndroidNative()) return;
    await reclaimFiles([
        ...(await collectFileRefs(db, 'thumbnails')),
        ...(await collectFileRefs(db, 'mediaBlobs')),
    ]);
};

let cachedIsQuotaCapped: boolean | undefined;

/**
 * Whether the current platform enforces a per-origin storage quota
 * (i.e. anything that isn't Electron). The answer is platform-static
 * for the lifetime of the process, so we memoise it.
 */
export const isQuotaCapped = (): boolean => {
    if (cachedIsQuotaCapped === undefined) {
        cachedIsQuotaCapped = !isElectron();
    }
    return cachedIsQuotaCapped;
};

// Bytes held by the thumbnails table, per open DB. `counted` is the last exact
// sum; `added` collects writes since then without subtracting the rows they
// replaced, so the total can only overstate usage, never hide an overrun.
interface ThumbnailTotal {
    added: number;
    counted?: number;
    scan?: Promise<number>;
}
const thumbnailTotals = new WeakMap<LibraryCacheDb, ThumbnailTotal>();

const totalFor = (db: LibraryCacheDb): ThumbnailTotal => {
    let total = thumbnailTotals.get(db);
    if (!total) {
        total = { added: 0 };
        thumbnailTotals.set(db, total);
    }
    return total;
};

// Exported so tests can cross chunk boundaries with a handful of rows.
export const evictionInternals = { scanChunk: 2_000 };

/**
 * Sum the `ByteSize` index on the thumbnails table without ever materialising
 * blob rows (`toArray()` would pull every Blob into memory). This still costs
 * one cursor step per cover, so:
 *  - zero-byte "no artwork" markers are skipped by the index range;
 *  - it runs in short transactions. One long read makes the next `LastUsed`
 *    write wait for it, and every cover lookup then queues behind that write;
 *  - concurrent callers share one walk.
 */
const sumThumbnailBytes = (db: LibraryCacheDb): Promise<number> => {
    const state = totalFor(db);
    state.scan ??= (async () => {
        const { scanChunk } = evictionInternals;
        const addedBefore = state.added;
        let total = 0;
        let after = 0;
        for (;;) {
            const sizes = (await db.thumbnails
                .where('ByteSize')
                .above(after)
                .limit(scanChunk)
                .keys()) as number[];
            const last = sizes[sizes.length - 1];
            const done = sizes.length < scanChunk;
            for (const size of sizes) if (done || size < last) total += size;
            if (done) break;
            // Rows with exactly the last size may continue past this chunk.
            total += last * (await db.thumbnails.where('ByteSize').equals(last).count());
            after = last;
        }
        state.counted = total;
        state.added -= addedBefore;
        return total;
    })().finally(() => {
        state.scan = undefined;
    });
    return state.scan;
};

/**
 * Best-effort estimate of total origin storage bytes used as reported
 * by the StorageManager API. Returns undefined when the API is
 * unavailable or throws.
 */
export const estimateBytes = async (): Promise<number | undefined> => {
    // Prefer summing actual Dexie row sizes — `navigator.storage.estimate()`
    // returns the WHOLE origin's quota usage (cookies, localStorage, every
    // IndexedDB database the origin touches), and on Chromium-based engines
    // it lags behind by tens of seconds while the user is actively
    // writing. Summing `db.thumbnails.ByteSize` + a coarse per-row
    // estimate for the entity tables is more responsive AND more
    // accurate to what the user means by "cache size".
    const db = getActiveCacheDb();
    if (db) {
        try {
            const [
                thumbnailBytes,
                trackmapBytes,
                albums,
                artists,
                songs,
                playlists,
                favorites,
                genres,
                lyrics,
                playlistSongs,
            ] = await Promise.all([
                sumThumbnailBytes(db),
                sumTrackmapBytes(db),
                db.albums.count(),
                db.artists.count(),
                db.songs.count(),
                db.playlists.count(),
                db.favorites.count(),
                db.genres.count(),
                db.lyrics.count(),
                db.playlistSongs.count(),
            ]);
            // Rough per-row sizes from observed payload widths in dev. We
            // could JSON.stringify every Payload for an exact number but
            // counting 18k rows is too slow for a UI refresh; the
            // estimates are conservative averages.
            const albumBytes = albums * 1024;
            const artistBytes = artists * 768;
            const songBytes = songs * 1536;
            const playlistBytes = playlists * 512;
            const favoriteBytes = favorites * 96;
            const genreBytes = genres * 192;
            const lyricsBytes = lyrics * 4096;
            const playlistSongBytes = playlistSongs * 256;
            return (
                thumbnailBytes +
                trackmapBytes +
                albumBytes +
                artistBytes +
                songBytes +
                playlistBytes +
                favoriteBytes +
                genreBytes +
                lyricsBytes +
                playlistSongBytes
            );
        } catch (err) {
            console.warn('[cache] estimateBytes Dexie sum failed', err);
        }
    }
    // Fallback to the navigator API when no DB is active or the sum
    // failed.
    try {
        if (typeof navigator === 'undefined') return undefined;
        const est = await navigator.storage?.estimate?.();
        return est?.usage;
    } catch {
        return undefined;
    }
};

/**
 * Total bytes occupied by thumbnail blobs in the active cache DB.
 * Metadata tables (albums, artists, songs, etc.) are not counted —
 * the dashboard combines this number with `estimateBytes()` for the
 * full picture. Returns 0 when no cache DB is active.
 */
export const cachedBytes = async (): Promise<number> => {
    const db = getActiveCacheDb();
    if (!db) return 0;
    try {
        // See sumThumbnailBytes() for why we read the ByteSize index
        // keys instead of materialising every Blob via toArray().
        const total = await sumThumbnailBytes(db);
        const rowCount = await db.thumbnails.count();
        if (rowCount >= LARGE_THUMBNAIL_ROW_WARN) {
            console.warn('[cache] thumbnail row count is very large', {
                rows: rowCount,
            });
        }
        return total;
    } catch (err) {
        console.warn('[cache] cachedBytes failed', { err });
        return 0;
    }
};

/**
 * Platform-derived default cap. Electron is uncapped. Other platforms
 * default to min(60% of the browser-reported quota, 2 GB). Falls back
 * to 2 GB if the StorageManager API is unavailable or throws.
 */
export const defaultCapBytes = async (): Promise<number> => {
    if (!isQuotaCapped()) return Number.POSITIVE_INFINITY;
    try {
        if (typeof navigator === 'undefined') return TWO_GB;
        const est = await navigator.storage?.estimate?.();
        const quota = est?.quota;
        if (typeof quota === 'number' && quota > 0) {
            return Math.min(Math.floor(quota * 0.6), TWO_GB);
        }
        return TWO_GB;
    } catch {
        return TWO_GB;
    }
};

/**
 * Effective cap — the user-configurable override (set from the Settings ->
 * Library sync dashboard) wins when present and positive; otherwise we
 * fall back to the platform default. Electron remains uncapped because
 * `defaultCapBytes()` returns +Infinity there.
 */
export const getCurrentCapBytes = async (): Promise<number> => {
    const configured = useSettingsStore.getState().localCache?.capacityBytes;
    if (typeof configured === 'number' && configured > 0) return configured;
    return defaultCapBytes();
};

/**
 * Run one LRU eviction pass. Always measures the thumbnails table exactly, so
 * call it rarely (see `scheduleEvict` for the write path). Updates the cache
 * store's `bytesUsed` field at the end of any pass that dropped rows.
 */
export const evict = async (): Promise<void> => {
    const db = getActiveCacheDb();
    if (!db) return;
    if (!isQuotaCapped()) return;

    const cap = await getCurrentCapBytes();
    const used = await cachedBytes();
    if (used <= cap) return;

    const target = cap * EVICT_TO_RATIO;
    const mustFree = used - target;
    console.info('[cache] eviction: starting pass', { cap, mustFree, used });

    let dropped = 0;
    let droppedCount = 0;

    // Phase 1 — evict thumbnails older than 7 days, oldest first. Stream via a
    // Dexie cursor over the `LastUsed` index (NOT `sortBy`/`toArray`, which
    // materialises every aged row — Blobs included — into the JS heap, the exact
    // anti-pattern phase 2 below documents and the file's `sumThumbnailBytes`
    // warns against). Null each Blob ref as we go and defer deletes to a chunked
    // `bulkDelete` after traversal (mutating the table mid-cursor is unsafe), so
    // peak heap stays O(1) row even when thousands of aged covers are pruned.
    const cutoff = Date.now() - SEVEN_DAYS_MS;
    try {
        const FLUSH_AT = 256;
        // Compound `[ItemId, Variant]` keys — the v12 primary key. A bare
        // `ItemId` would delete nothing (variants are separate rows).
        const toDelete: [string, string][] = [];
        const toRemoveFiles: BlobRef[] = [];
        await db.thumbnails
            .where('LastUsed')
            .below(cutoff)
            .until(() => used - dropped <= target)
            .each((row) => {
                const itemId = row.ItemId;
                const variant = row.Variant;
                const byteSize = row.ByteSize;
                // Filesystem-backed rows keep their bytes in a file; queue it
                // for removal before nulling the (idb-only) Blob ref.
                const file = reclaimableCoverFile(db, row);
                if (file) toRemoveFiles.push(file);
                (row as { Blob?: Blob }).Blob = undefined;
                toDelete.push([itemId, variant]);
                dropped += byteSize;
                droppedCount += 1;
            });
        for (let i = 0; i < toDelete.length; i += FLUSH_AT) {
            const chunk = toDelete.slice(i, i + FLUSH_AT);
            try {
                await db.thumbnails.bulkDelete(chunk);
            } catch (err) {
                console.warn('[cache] eviction: phase 1 bulkDelete failed', { err });
            }
        }
        await reclaimFiles(toRemoveFiles);
    } catch (err) {
        console.warn('[cache] eviction: phase 1 query failed', { err });
    }

    // Phase 2 — if still over, stream remaining thumbnails by
    // `LastUsed` ascending via a Dexie cursor and queue deletions.
    // The previous implementation used `.toArray()`, which is the
    // exact anti-pattern `sumThumbnailBytes` warns against:
    // materialising every row pulls each `Blob` into the JS heap
    // (tens to hundreds of MB on a hydrated library) purely to read
    // the indexed `ItemId` + `ByteSize` columns. The cursor walk
    // keeps at most one row resident at a time and we null the
    // `Blob` reference immediately so V8 can reclaim it before the
    // cursor advances; deletes are flushed in chunks via
    // `bulkDelete()` after iteration to avoid mutating the table
    // we're traversing.
    //
    // Note: the current schema (see `db.ts`) indexes `LastUsed` and
    // `ByteSize` separately but has no compound index that would let
    // us read both via a Blob-free `.keys()` projection. Until such
    // an index exists, the row IS read briefly during traversal —
    // but the Blob reference is dropped before the next step, so
    // peak heap occupancy is O(1) row, not O(N).
    if (used - dropped > target) {
        try {
            const FLUSH_AT = 256;
            // Compound `[ItemId, Variant]` keys — the v12 primary key. A bare
            // `ItemId` would delete nothing (see phase 1).
            const toDelete: [string, string][] = [];
            const toRemoveFiles: BlobRef[] = [];
            await db.thumbnails
                .orderBy('LastUsed')
                .until(() => used - dropped <= target)
                .each((row) => {
                    const itemId = row.ItemId;
                    const variant = row.Variant;
                    const byteSize = row.ByteSize;
                    const file = reclaimableCoverFile(db, row);
                    if (file) toRemoveFiles.push(file);
                    // Drop the Blob ref ASAP — see comment block
                    // above. The row object is about to go out of
                    // scope but the Blob is by far its heaviest
                    // field, so explicit nulling lets the GC reclaim
                    // it without waiting for the cursor microtask.
                    (row as { Blob?: Blob }).Blob = undefined;
                    toDelete.push([itemId, variant]);
                    dropped += byteSize;
                    droppedCount += 1;
                });
            // Flush in fixed-size chunks so very large evictions
            // don't fire a single multi-thousand-row write txn.
            for (let i = 0; i < toDelete.length; i += FLUSH_AT) {
                const chunk = toDelete.slice(i, i + FLUSH_AT);
                try {
                    await db.thumbnails.bulkDelete(chunk);
                } catch (err) {
                    console.warn('[cache] eviction: bulkDelete failed', {
                        count: chunk.length,
                        err,
                    });
                }
            }
            await reclaimFiles(toRemoveFiles);
        } catch (err) {
            console.warn('[cache] eviction: phase 2 query failed', { err });
        }
    }

    clearThumbnailFileUrls();

    console.info('[cache] eviction: dropped', {
        count: droppedCount,
        freedBytes: dropped,
    });

    if (used - dropped > cap) {
        // Shouldn't happen — thumbnails are the only sized rows we
        // track, so dropping them all must take us under any sane cap.
        // Logged defensively in case ByteSize accounting drifts.
        console.warn('[cache] eviction: cap still exceeded after full thumbnail eviction', {
            cap,
            remaining: used - dropped,
        });
    }

    try {
        useCacheStore.getState().actions.setBytesUsed((await estimateBytes()) ?? undefined);
    } catch (err) {
        console.warn('[cache] eviction: setBytesUsed failed', { err });
    }

    console.info('[cache] eviction: pass complete', {
        dropped: droppedCount,
        finalBytes: used - dropped,
    });
};

/**
 * Wipe every cache table. Powers the "Clear cache → everything"
 * button in the settings dashboard. Pending mutations are included
 * — there is no legitimate state in which the user wants the cache
 * wiped but their queued offline edits preserved.
 */
export const clearAllCacheData = async (): Promise<void> => {
    const db = getActiveCacheDb();
    if (!db) return;
    const files = await collectFileRefs(db, 'thumbnails');
    await Promise.all([
        db.albums.clear(),
        db.artists.clear(),
        db.favorites.clear(),
        db.genres.clear(),
        db.lyrics.clear(),
        db.mutationQueue.clear(),
        db.playlists.clear(),
        db.playlistSongs.clear(),
        db.songs.clear(),
        db.syncMeta.clear(),
        db.thumbnails.clear(),
        clearTrackmaps(),
    ]);
    thumbnailTotals.delete(db);
    clearThumbnailFileUrls();
    // Awaited: a re-sync started right after this writes the same file names.
    await reclaimFiles(files);
    console.info('[cache] eviction: cleared all cache tables');
};

/**
 * Wipe only the thumbnails table.
 */
export const clearThumbnails = async (): Promise<void> => {
    const db = getActiveCacheDb();
    if (!db) return;
    const files = await collectFileRefs(db, 'thumbnails');
    await db.thumbnails.clear();
    thumbnailTotals.delete(db);
    clearThumbnailFileUrls();
    await reclaimFiles(files);
    console.info('[cache] eviction: cleared thumbnails');
};

let evictScheduled = false;

/**
 * Check the cap in a while, when the app is idle. Coalesces bursts, and waits
 * out a running sweep (its writes would serialize against the measurement; the
 * thumbnail sweep runs its own pass when it ends). The exact measurement is
 * skipped as long as the running total is known and fits.
 */
export const scheduleEvict = (): void => {
    if (!isQuotaCapped() || evictScheduled) return;
    evictScheduled = true;
    runWhenIdle(() => {
        evictScheduled = false;
        if (useCacheStore.getState().sweep) {
            scheduleEvict();
            return;
        }
        void (async () => {
            const db = getActiveCacheDb();
            if (!db) return;
            const { added, counted } = totalFor(db);
            if (counted !== undefined && counted + added <= (await getCurrentCapBytes())) return;
            await evict();
        })();
    }, EVICT_DELAY_MS);
};

if (typeof window !== 'undefined') {
    window.addEventListener('feishin:thumbnail-written', (event) => {
        const db = getActiveCacheDb();
        if (db) totalFor(db).added += (event as CustomEvent<{ bytes: number }>).detail?.bytes ?? 0;
        scheduleEvict();
    });
}
