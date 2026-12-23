// Local thumbnail blob store. Reads/writes the `thumbnails` table in the
// active cache DB, with in-flight dedup so concurrent `<CachedImage>`s for
// the same item share a single fetch. Falls back to the original URL
// whenever the cache is unavailable or any step throws — image rendering
// must never break because of the cache.

import type { ImageRequest } from '/@/shared/types/domain-types';

import type { BlobRef } from './backends/types';
import type { LibraryCacheDb } from './db';
import type { CachedThumbnail } from './types';

import { backendForRef, getActiveBackend } from './backends/active-backend';
import { pathFor } from './backends/capacitor-fs-backend';
import { imageStorageKey, refForRow, rowFieldsForRef } from './backends/types';
import { awaitActiveCacheDb, dbName, getActiveCacheDb } from './db';
import { recordStat } from './stats';
import { useCacheStore } from './store';
import { missTtlMs } from './sync/miss-ttl';
import { isServerStressed, noteOk, noteRateLimit } from './sync/rate-limit-cooldown';
import {
    isRowHashStale,
    nearestLargerVariant,
    variantConfigHash,
    type VariantName,
} from './variant-config';

import {
    getIsOnline,
    markServerReachable,
    markServerUnreachable,
    subscribeIsOnline,
} from '/@/renderer/lib/network-status';
import { useAuthStore } from '/@/renderer/store/auth.store';
import {
    DEFAULT_IMAGE_VARIANTS,
    type LocalCacheImageVariants,
    useSettingsStore,
} from '/@/renderer/store/settings.store';
import { logger } from '/@/renderer/utils/logger';
import {
    NO_ARTWORK_URL,
    PENDING_SYNC_URL,
    registerThumbnailDegradedProbe,
    registerThumbnailUrlCache,
} from '/@/shared/components/image/use-native-image';
import { ServerType } from '/@/shared/types/domain-types';

// Single cache size for every blob. Covers any reasonable mobile / tablet
// / desktop full-screen player display; on lower-DPR display surfaces the
// browser downscales cleanly via CSS. Exposed so the sweep can request
// the same upstream resize the resolver does.
export const MAX_CACHE_SIZE = 1024;

// Normalise the resolver's 2nd argument. Historically this was the caller's
// numeric display `size` (ignored for keying); the variant cache (schema
// v11) keys on the surface bucket instead. Legacy callers that still pass a
// number — or anything non-string — collapse to the full-size variant so
// they keep working until Task 6 threads the real bucket through.
const normaliseVariant = (variant: number | string | undefined): string =>
    typeof variant === 'string' && variant.length > 0 ? variant : 'fullScreen';

// Normalises the resolver's request argument so callers can pass either a
// bare URL (legacy callers like `<CachedImage>`) OR a full `ImageRequest`
// with auth headers + credentials.
//
// IMPORTANT: do NOT default `credentials` to 'include'. The previous
// build forced `credentials: 'include'` on every image fetch, which
// turned Jellyfin's image preflight into a credentialed CORS check.
// Jellyfin replies `Access-Control-Allow-Origin: *` to image OPTIONS
// requests, and the browser rejects that combination — every fetch
// then throws `TypeError: Failed to fetch` (this is exactly what the
// user surfaced via the console log viewer). The Authorization header
// alone is enough to authenticate the request.
const normaliseRequest = (
    request: ImageRequest | string,
): { credentials?: RequestCredentials; headers?: Record<string, string>; url: string } => {
    if (typeof request === 'string') {
        return { url: request };
    }
    return {
        credentials: request.credentials,
        headers: request.headers,
        url: request.url,
    };
};

// Size-bearing query params we know how to rewrite. Jellyfin uses
// `width`/`height` (+ the `fillWidth`/`fillHeight`/`maxWidth`/`maxHeight`
// family); Subsonic/Navidrome use `size` (some servers also expose
// `imageSize`).
const SIZE_PARAMS = [
    'width',
    'height',
    'fillWidth',
    'fillHeight',
    'maxWidth',
    'maxHeight',
    'size',
    'imageSize',
];

// Rewrite any size-bearing query params on the upstream URL to a target
// pixel size, so a "download per size" variant fetch lands the exact
// resolution the surface needs. `px === 0` means "original" — we strip the
// size params entirely so the server returns its native-resolution cover.
// If the URL can't be parsed (some Capacitor schemes) we return it
// unchanged and let the browser fetch what the caller provided.
export const rewriteUrlToVariantSize = (url: string, px: number): string => {
    try {
        const parsed = new URL(url);
        const params = parsed.searchParams;
        const original = px === 0;
        const target = String(px);
        let touched = false;
        for (const key of SIZE_PARAMS) {
            if (params.has(key)) {
                if (original) params.delete(key);
                else params.set(key, target);
                touched = true;
            }
        }
        if (!touched) return url;
        return parsed.toString();
    } catch {
        return url;
    }
};

// Module-level dedup map. Keyed by `itemId` — any concurrent calls for
// the same item, regardless of caller-supplied display size, share the
// single upstream fetch. The promise resolves to {blob, bytes} so each
// caller creates its OWN `URL.createObjectURL` (and is responsible for
// revoking it). Sharing the URL string across callers would cause the
// sweep's no-render path (which has nowhere to revoke) to leak — or
// worse, to revoke a URL still in use by a concurrent <BaseImage>.
export interface ResolverResult {
    // The raw blob (cache hit or fresh fetch). Undefined on negative-
    // cache hit, abort, or fetch failure — caller falls back to the
    // original URL.
    blob: Blob | undefined;
    bytes: number;
    // A native file URL (Capacitor `convertFileSrc`) for a file-backed cover.
    // Set INSTEAD of `blob` on the fs fast path: the <img> renders it directly,
    // so there's no base64 file read, no `createObjectURL`, and no inline blob
    // in the IndexedDB row — the cover paints without an IndexedDB blob read.
    fileUrl?: string;
    // True when the miss is AUTHORITATIVE: the server already told us this
    // item has no artwork (a fresh 404 / negative-cache marker). Display
    // callers surface their placeholder immediately instead of re-fetching
    // the raw URL — which 404s again online and, against an unreachable
    // server, leaves the cell in a skeleton for the full fetch timeout.
    noArtwork?: boolean;
}
const inFlight = new Map<string, Promise<ResolverResult>>();
// Display-path tasks (cache-only: they never fetch an uncached bounded cover).
// A fetching caller (sweep / background regenerate) must not join one, or it
// inherits a zero-byte "pending" result instead of fetching.
const displayTasks = new WeakSet<Promise<ResolverResult>>();

// Consecutive image-fetch transport timeouts across the whole resolver. A
// SINGLE slow cover (one 20s stall) used to flip the global offline latch and
// park every cache sweep "offline" — far too trigger-happy when tens of
// thousands of covers sweep a phone-hosted server. Require a short STREAK of
// timeouts with no intervening HTTP response (a genuinely dead host, not one
// slow item) before latching offline. Reset on ANY response (even an error
// status — that still proves the server is reachable).
const IMAGE_TIMEOUT_LATCH_THRESHOLD = 3;
let consecutiveImageTimeouts = 0;

// ---------------------------------------------------------------------------
// Bounded concurrency for DISPLAY-path resolves.
//
// A grid mounting 50+ cells used to kick 50 concurrent resolver tasks — 50
// racing IndexedDB gets (serialized against any active sweep's writes) and,
// on a cold cache, 50 simultaneous network fetches + blob handling. The
// renderer visibly hung while the burst drained. The gate below caps how many
// resolver tasks run their heavy section at once; waiters are woken LIFO so
// the most recently requested covers — the ones currently on screen during a
// scroll — are served first. Sweep-path resolves (_skipBlobUrl) bypass the
// gate: the sweep already runs under its own worker pool and must not be
// throttled by (or starve) the display path.
const RESOLVE_CONCURRENCY = 8;
let resolveActive = 0;
const resolveWaiters: (() => void)[] = [];

const acquireResolveSlot = async (): Promise<void> => {
    if (resolveActive < RESOLVE_CONCURRENCY) {
        resolveActive += 1;
        return;
    }
    // The slot is inherited from the releaser — no increment on wake.
    await new Promise<void>((resolve) => {
        resolveWaiters.push(resolve);
    });
};

const releaseResolveSlot = (): void => {
    const next = resolveWaiters.pop(); // LIFO: newest request first
    if (next) {
        next();
        return;
    }
    resolveActive -= 1;
};

// Compose the per-variant key used by every dedup / shared-URL map below.
// Two consumers of the SAME (item, surface bucket) share one fetch + one
// object URL; a different bucket of the same item resolves independently.
const variantKey = (itemId: string, variant: string): string => `${itemId}::${variant}`;

// ---------------------------------------------------------------------------
// Blob backend bridge for thumbnails.
//
// Thumbnail bytes go through the same pluggable backend as offline audio:
// inline in the Dexie row (idb backend, the historical layout) or in a file
// under the chosen Android volume (capacitor-fs backend). The row carries a
// Path instead of a Blob in the latter case. We "rehydrate" fs rows on read —
// loading the file into `row.Blob` right after each Dexie fetch — so every
// downstream object-URL / size / staleness code path stays byte-for-byte the
// same regardless of where the bytes live. Image blobs are small, so loading
// them into memory (rather than using convertFileSrc) keeps the existing
// shared-object-URL refcount machinery intact.

// Fill `row.Blob` from the filesystem backend for fs-backed rows that carry a
// Path but no inline Blob. Mutates and returns the row. Negative-cache markers
// (no Path, no Blob) and idb rows pass through untouched.
const rehydrateRow = async <T extends CachedThumbnail | undefined>(row: T): Promise<T> => {
    if (!row || row.Blob || !row.Path) return row;
    const ref = refForRow(row);
    if (!ref) return row;
    try {
        row.Blob = await backendForRef(ref).load(ref);
    } catch (err) {
        console.warn('[image-variants] thumbnail rehydrate failed', {
            error: (err as Error)?.message,
            itemId: row.ItemId,
            variant: row.Variant,
        });
    }
    return row;
};

/**
 * The file to delete along with a cover row, if any. Names written before they
 * carried the owning DB are shared by every account on the device, so such a
 * file is only given up when no other account is left that may still show it.
 */
export const reclaimableCoverFile = (
    db: LibraryCacheDb,
    row: CachedThumbnail,
): BlobRef | undefined => {
    if (!row.Path) return undefined;
    const ref = refForRow(row);
    const ownName = pathFor('', 'image', imageStorageKey(db.name, row.ItemId, row.Variant));
    if (row.Path.endsWith(ownName)) return ref;
    const otherAccount = Object.values(useAuthStore.getState().serverList).some(
        ({ id, userId }) => userId && dbName(id, userId) !== db.name,
    );
    return otherAccount ? undefined : ref;
};

/**
 * Store a cover: its bytes through the active backend, then the row that points
 * at them. Every cover write goes through here, so eviction sees its size and
 * the file of a replaced row is removed - but only once nothing references it.
 */
export const putThumbnail = async (
    db: LibraryCacheDb,
    row: Omit<CachedThumbnail, 'Blob' | 'ByteSize'>,
    blob: Blob,
): Promise<void> => {
    const { ItemId, Variant } = row;
    const key = imageStorageKey(db.name, ItemId, Variant);
    const ref = await getActiveBackend().store('image', key, blob);
    const previous = ref.kind === 'fs' ? await db.thumbnails.get([ItemId, Variant]) : undefined;
    await db.thumbnails.put({
        ...row,
        // Always present (CachedThumbnail requires the key); idb overrides it.
        Blob: undefined,
        ByteSize: blob.size,
        ...rowFieldsForRef(ref),
    });
    emitWritten(blob.size);
    if (ref.kind !== 'fs') return;
    sharedFileUrls.delete(variantKey(ItemId, Variant));
    if (!previous) return;
    if (previous.Path === ref.path) {
        bumpFileRevision(ref.path);
        return;
    }
    const replaced = reclaimableCoverFile(db, previous);
    if (replaced) await backendForRef(replaced).remove(replaced);
};

/** Delete a cover's row, file and remembered URL, so that the next resolve fetches it again. */
export const dropThumbnail = async (db: LibraryCacheDb, row: CachedThumbnail): Promise<void> => {
    await db.thumbnails.delete([row.ItemId, row.Variant]);
    sharedFileUrls.delete(variantKey(row.ItemId, row.Variant));
    const file = reclaimableCoverFile(db, row);
    if (file?.kind !== 'fs') return;
    bumpFileRevision(file.path);
    await backendForRef(file).remove(file);
};

// ---------------------------------------------------------------------------
// Shared object-URL keep-alive (refcounted).
//
// Previously every mounted consumer called `URL.createObjectURL` for the
// SAME cached Blob, so scrolling a grid churned thousands of short-lived
// blob: URLs (each holding a live Blob reference until revoked). This map
// keeps ONE object URL per (item, variant) alive for the lifetime of its
// mounted consumers and revokes it only once the last consumer releases it.
//
// Keyed by the SAME `[itemId, variant]` compound key as the blob handoff
// (`variantKey`) — NOT by bare `itemId`. The variant cache (schema v11)
// stores a distinct pre-sized blob per surface bucket, so two surfaces of
// the same item rendering at different variants (e.g. an `itemCard` grid +
// the `fullScreen` now-playing cover) must each get their OWN object URL.
// Keying by bare itemId collapsed the second caller onto the first
// variant's task and handed back the wrong-variant URL (or, when the
// handoff slot for its variant was empty, `undefined` → the raw network
// URL, the >10s offline/mobile load). A consumer calls
// `acquireThumbnailUrl` (which resolves the blob, mints the URL once, and
// bumps the refcount) and `releaseThumbnailUrl(itemId, variant)` on
// unmount / input change. Legacy callers that still use `resolveThumbnail`
// directly keep their own per-call URL + revoke lifecycle and are
// unaffected.
interface SharedObjectUrl {
    refCount: number;
    url: string;
}
const sharedObjectUrls = new Map<string, SharedObjectUrl>();

// File-backed covers (Android) render from a stable native file URL, so there
// is no blob to hold and nothing to refcount or revoke: remembering the string
// is enough to paint a re-mounted cell synchronously. Only exact, fresh rows
// are recorded - a substitute here would keep the exact cover from loading.
const FILE_URL_CAP = 1_000;
const sharedFileUrls = new Map<string, string>();

const rememberFileUrl = (key: string, url: string): void => {
    sharedFileUrls.delete(key);
    sharedFileUrls.set(key, url);
    if (sharedFileUrls.size > FILE_URL_CAP) {
        sharedFileUrls.delete(sharedFileUrls.keys().next().value as string);
    }
};

// A rewritten cover keeps its file name, and a WebView does not repaint a URL it
// already shows, so each rewrite in this session gets a new URL. The native file
// servers look at the path only.
const fileRevisions = new Map<string, number>();

const bumpFileRevision = (path: string): void => {
    fileRevisions.set(path, (fileRevisions.get(path) ?? 0) + 1);
};

const nativeFileUrl = (ref: BlobRef | undefined): string | undefined => {
    if (ref?.kind !== 'fs') return undefined;
    const url = backendForRef(ref).resolveUrl?.(ref);
    const revision = fileRevisions.get(ref.path);
    return url && revision ? `${url}?v=${revision}` : url;
};

/** Forget all file URLs; call after cover files were deleted or moved. */
export const clearThumbnailFileUrls = (): void => sharedFileUrls.clear();

// Zero-ref keep-alive. When the last consumer releases a shared URL we do
// NOT revoke immediately: scrolling a grid unmounts cells constantly, and an
// instant revoke meant scrolling BACK re-paid the async Dexie roundtrip (and
// flashed a skeleton) for art that was just on screen. Released entries
// linger for a grace period and can be re-adopted synchronously via
// `peekThumbnailUrl`; a cap bounds how much blob memory the lingering
// entries can hold (oldest evicted first).
const ZERO_REF_GRACE_MS = 90_000;
const ZERO_REF_SWEEP_MS = 30_000;
const ZERO_REF_CAP = 200;
// key -> released-at timestamp. Map insertion order doubles as the LRU.
const zeroRefSince = new Map<string, number>();
let zeroRefSweepTimer: null | ReturnType<typeof setTimeout> = null;

const revokeSharedEntry = (key: string): void => {
    const entry = sharedObjectUrls.get(key);
    sharedObjectUrls.delete(key);
    zeroRefSince.delete(key);
    if (!entry) return;
    try {
        URL.revokeObjectURL(entry.url);
    } catch {
        // Revoke can throw on already-revoked / invalid URLs in some
        // runtimes; nothing actionable, the entry is already gone.
    }
};

const scheduleZeroRefSweep = (): void => {
    if (zeroRefSweepTimer || zeroRefSince.size === 0) return;
    zeroRefSweepTimer = setTimeout(() => {
        zeroRefSweepTimer = null;
        const now = Date.now();
        for (const [key, since] of zeroRefSince) {
            if (now - since < ZERO_REF_GRACE_MS) continue;
            const entry = sharedObjectUrls.get(key);
            // Re-adopted entries are pruned from the queue on adoption, but
            // be defensive: never revoke a URL with live consumers.
            if (entry && entry.refCount > 0) {
                zeroRefSince.delete(key);
                continue;
            }
            revokeSharedEntry(key);
        }
        scheduleZeroRefSweep();
    }, ZERO_REF_SWEEP_MS);
};

// A consumer took a reference again — the entry is no longer eligible for
// the zero-ref sweep.
const cancelZeroRefEviction = (key: string): void => {
    zeroRefSince.delete(key);
};

// Enforce the zero-ref cap (oldest lingering entries revoked first) and make
// sure the sweep timer is armed. Shared by release + bulk preload.
const settleZeroRefQueue = (): void => {
    while (zeroRefSince.size > ZERO_REF_CAP) {
        const oldest = zeroRefSince.keys().next().value;
        if (oldest === undefined) break;
        revokeSharedEntry(oldest);
    }
    scheduleZeroRefSweep();
};

/**
 * Bulk-prime the shared URL cache for a page of items: ONE Dexie bulkGet for
 * every [itemId, variant] pair instead of N independent gets racing per cell.
 * Cache hits are minted as zero-ref shared URLs parked in the grace window
 * (file-backed rows just record their file URL), so cells that mount afterwards
 * adopt them SYNCHRONOUSLY - no per-cell IndexedDB roundtrip, no skeleton frame.
 * Misses and stale rows are left to the per-cell resolver (fetch/fallback).
 * Fire-and-forget; failures are swallowed (rendering never depends on this).
 */
export const preloadThumbnailUrls = async (
    itemIds: (null | string | undefined)[],
    variant: number | string,
): Promise<void> => {
    // Wait out the cold-start boot race (lifecycle opens the DB post-mount)
    // so the very first page write still gets its bulk prime. The loader
    // bounds how long it waits for us, so this can't delay row rendering.
    const db = isLocalCacheEnabled() ? await awaitActiveCacheDb() : getActiveCacheDb();
    if (!db) return;

    const resolvedVariant = normaliseVariant(variant);
    const wanted = [...new Set(itemIds.filter((id): id is string => Boolean(id)))].filter(
        (id) => !isHeldInMemory(variantKey(id, resolvedVariant)),
    );
    if (wanted.length === 0) return;

    let rows: (CachedThumbnail | undefined)[];
    try {
        // RAW rows — do NOT rehydrate. A file-backed (fs) cover renders from a
        // native file URL via the resolver's fast path, so it needs no
        // pre-minted blob. Rehydrating here would base64-load EVERY grid cover
        // off disk just to mint a shared blob: URL the cover never uses — and
        // worse, that blob then shadowed the file URL through the synchronous
        // seed/peek, so album/artist grids rendered base64 blobs instead of
        // file URLs. Only idb (inline-Blob) rows fall through to the mint.
        rows = await db.thumbnails.bulkGet(
            wanted.map((id) => [id, resolvedVariant] as [string, string]),
        );
    } catch {
        return;
    }

    const now = Date.now();
    let minted = 0;
    for (const row of rows ?? []) {
        const file = fsFileUrlForRow(row);
        if (row && file && !file.stale) {
            rememberFileUrl(variantKey(row.ItemId, resolvedVariant), file.fileUrl);
            touchLastUsed(row);
            continue;
        }
        if (!row?.Blob || isStaleRow(row)) continue;
        const key = variantKey(row.ItemId, resolvedVariant);
        // A concurrent acquire may have landed while the bulkGet was in
        // flight — never clobber a live entry.
        if (sharedObjectUrls.has(key)) continue;
        const url = URL.createObjectURL(row.Blob);
        sharedObjectUrls.set(key, { refCount: 0, url });
        zeroRefSince.set(key, now);
        minted += 1;
    }
    if (minted > 0) {
        settleZeroRefQueue();
    }
};

// Test-only: drop every shared URL (revoking them) and clear the zero-ref
// queue + timer, so module-level state can't leak between tests.
export const __resetSharedThumbnailUrls = (): void => {
    for (const key of [...sharedObjectUrls.keys()]) {
        revokeSharedEntry(key);
    }
    zeroRefSince.clear();
    if (zeroRefSweepTimer) {
        clearTimeout(zeroRefSweepTimer);
        zeroRefSweepTimer = null;
    }
    sharedFileUrls.clear();
};

// In-flight dedup for `acquireThumbnailUrl`. Concurrent acquires for the
// same (item, variant) (the common case while a grid mounts a row of
// cards) share a single resolve + a single `URL.createObjectURL`, then
// each bumps the shared refcount once their promise settles. Without this,
// racing acquires could each mint their own URL and leak all but one.
// Keyed by `variantKey` so a different variant of the same item resolves
// on its own task and gets its own blob.
interface AcquireResult {
    // True when `objectUrl` is a native FILE URL (convertFileSrc), not a
    // refcounted shared blob: URL — awaiters return it verbatim.
    isFileUrl?: boolean;
    // True when the miss was authoritative (404 / negative cache) — the
    // awaiters return the NO_ARTWORK_URL sentinel instead of the raw URL.
    noArtwork?: boolean;
    // The shared blob: URL when the resolve produced a cached blob, or
    // undefined on miss/failure (caller falls back to the raw URL).
    objectUrl: string | undefined;
    // True when the cover isn't cached yet (sync-only) — awaiters return
    // PENDING_SYNC_URL so the consumer paints a placeholder, never the network.
    pending?: boolean;
}
const acquireInFlight = new Map<string, Promise<AcquireResult>>();

// Transient hand-off slot: `resolveThumbnail` run with `_wantBlob` stashes
// the resolved Blob here keyed by `[itemId, variant]` so the (deduped)
// acquire task can mint exactly one shared object URL. Drained immediately
// by the task.
const lastResolvedBlob = new Map<string, Blob>();
const takeResolvedBlob = (key: string): Blob | undefined => {
    const blob = lastResolvedBlob.get(key);
    if (blob) lastResolvedBlob.delete(key);
    return blob;
};

// Parallel hand-off for the authoritative no-artwork outcome (fresh 404 or
// negative-cache marker, with no substitute variant cached). Drained by the
// acquire task alongside the blob slot so the consumer can surface its
// placeholder instead of re-fetching the raw URL.
const lastResolvedNoArt = new Set<string>();
const takeResolvedNoArt = (key: string): boolean => lastResolvedNoArt.delete(key);

// Stashed by the _wantBlob resolve path when the cover isn't cached yet
// (sync-only, sweep hasn't reached it) — so the shared-refcount acquire can
// surface PENDING_SYNC_URL instead of the raw URL. Mirrors lastResolvedNoArt.
const lastResolvedPending = new Set<string>();
const takeResolvedPending = (key: string): boolean => lastResolvedPending.delete(key);

// Hand-off slot for the fs fast path: a `_wantBlob` resolve that found a
// file-backed cover stashes its native file URL (Capacitor convertFileSrc)
// here so the shared-acquire path returns it DIRECTLY — no blob, no
// createObjectURL, no refcounted shared entry. Drained by acquireThumbnailUrl.
const lastResolvedFileUrl = new Map<string, string>();
const takeResolvedFileUrl = (key: string): string | undefined => {
    const v = lastResolvedFileUrl.get(key);
    if (v !== undefined) lastResolvedFileUrl.delete(key);
    return v;
};

/**
 * Acquire a stable, shared `blob:` URL for an item's cached thumbnail at a
 * specific surface variant, resolving the blob through the cache pipeline
 * if needed. The returned URL is reference-counted: the caller MUST pair
 * every successful acquire (one that returns a `blob:` URL) with a
 * `releaseThumbnailUrl(itemId, variant)` carrying the SAME variant once it
 * is done displaying it. On a cache miss / failure the resolver's fallback
 * (the raw URL) is returned and is NOT refcounted — releasing it is a
 * no-op.
 *
 * All dedup / shared-URL bookkeeping is keyed by `[itemId, variant]`, so
 * two surfaces of the same item rendering at DIFFERENT variants each get
 * their own variant's blob (no cross-variant handoff).
 */
export const acquireThumbnailUrl = async (
    itemId: string,
    variant: number | string,
    request: ImageRequest | string,
    options?: ResolveThumbnailOptions,
): Promise<string> => {
    const { url } = normaliseRequest(request);
    const resolvedVariant = normaliseVariant(variant);
    // Every map below — blob handoff, shared object URL, acquire dedup — is
    // keyed by this compound `[itemId, variant]` key so concurrent acquires
    // for the same item at different variants never collapse onto each
    // other's task or blob.
    const key = variantKey(itemId, resolvedVariant);

    // Fast path: a live shared URL already exists for this (item, variant).
    // Bump the refcount and hand the same string back — no new blob: URL
    // minted.
    const existing = sharedObjectUrls.get(key);
    if (existing) {
        existing.refCount += 1;
        cancelZeroRefEviction(key);
        return existing.url;
    }

    // Dedup concurrent acquires so the blob is resolved and the object URL
    // minted exactly once, regardless of how many cards mount at the same
    // tick. Each awaiter bumps the refcount below.
    let task = acquireInFlight.get(key);
    if (!task) {
        task = (async (): Promise<AcquireResult> => {
            try {
                await resolveThumbnail(itemId, resolvedVariant, request, {
                    ...options,
                    // Stash the raw Blob (if any) without minting a per-call
                    // URL; we mint exactly one shared URL here instead.
                    _wantBlob: true,
                });
                // FS fast path: a file-backed cover stashed a native file URL
                // (convertFileSrc). Return it verbatim — it's a stable string,
                // not a refcounted blob: URL, so it skips the shared registry.
                const fileUrl = takeResolvedFileUrl(key);
                if (fileUrl) return { isFileUrl: true, objectUrl: fileUrl };
                const blob = takeResolvedBlob(key);
                if (!blob) {
                    return {
                        noArtwork: takeResolvedNoArt(key),
                        objectUrl: undefined,
                        pending: takeResolvedPending(key),
                    };
                }
                // Seed the shared entry with refCount 0; every awaiter
                // (including this one) bumps it to its final value after
                // the task settles.
                const objectUrl = URL.createObjectURL(blob);
                sharedObjectUrls.set(key, { refCount: 0, url: objectUrl });
                return { objectUrl };
            } finally {
                acquireInFlight.delete(key);
            }
        })();
        acquireInFlight.set(key, task);
    }

    const result = await task;
    if (!result.objectUrl) {
        // Authoritative no-artwork: surface the sentinel so the consumer
        // shows its placeholder instead of re-fetching the raw URL.
        if (result.noArtwork) return NO_ARTWORK_URL;
        // Not cached yet (sync-only): placeholder, never the network — it
        // repaints when the sweep writes the row.
        if (result.pending) return PENDING_SYNC_URL;
        // Cache miss / failure — fall back to the raw URL (un-refcounted).
        return url;
    }
    // FS file URL: a stable string, not a refcounted shared blob — return it
    // as-is (no sharedObjectUrls entry, no refcount, nothing to release).
    if (result.isFileUrl) return result.objectUrl;
    // The shared entry may already have been fully released + revoked
    // between the task settling and this awaiter resuming (rare: every
    // earlier awaiter mounted and unmounted before we got here). If so the
    // URL is dead; fall back to the raw URL and let a fresh acquire run.
    const entry = sharedObjectUrls.get(key);
    if (!entry || entry.url !== result.objectUrl) {
        return url;
    }
    entry.refCount += 1;
    return entry.url;
};

/**
 * Release a previously-acquired shared thumbnail URL. Decrements the
 * refcount for the given `[itemId, variant]` and revokes the underlying
 * object URL once the last consumer lets go. Callers MUST pass the SAME
 * variant they acquired with. Safe to call with a non-shared (raw
 * fallback) item/variant — it is a no-op when the pair isn't tracked.
 */
export const releaseThumbnailUrl = (
    itemId: string,
    variant?: number | string,
    url?: string,
): void => {
    // A release carrying the consumer's own URL may refer to an entry that an
    // upgrade has displaced from the keyed registry — settle it against the
    // orphan map so the refcount of the entry now under the key (the FRESH
    // blob) is never corrupted by a stale consumer's release.
    if (url && orphanedUrls.has(url)) {
        releaseOrphanedUrl(url);
        return;
    }
    const key = variantKey(itemId, normaliseVariant(variant));
    const entry = sharedObjectUrls.get(key);
    if (!entry) return;
    // URL-carrying release that matches neither the orphan map nor the keyed
    // entry: the consumer's blob was already fully settled (revoked) — a
    // keyed decrement would hit the WRONG (newer) entry.
    if (url && entry.url !== url) return;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
        entry.refCount = 0;
        // Keep the URL alive for the grace window so a scroll-back / route
        // return re-adopts it synchronously instead of re-paying the Dexie
        // roundtrip. The cap bounds lingering blob memory (oldest first).
        zeroRefSince.delete(key);
        zeroRefSince.set(key, Date.now());
        while (zeroRefSince.size > ZERO_REF_CAP) {
            const oldest = zeroRefSince.keys().next().value;
            if (oldest === undefined) break;
            revokeSharedEntry(oldest);
        }
        scheduleZeroRefSweep();
    }
};

/**
 * Synchronous fast path for already-resolved covers: if a live shared URL
 * exists for this (item, variant) — including one lingering in the zero-ref
 * grace window — take a reference and return it with NO async hop, so the
 * consumer can paint without ever entering a loading/skeleton state. Returns
 * undefined when nothing is held in memory (caller goes through the async
 * acquire). Every non-undefined return MUST be paired with
 * `releaseThumbnailUrl(itemId, variant)`.
 */
export const peekThumbnailUrl = (itemId: string, variant?: number | string): string | undefined => {
    return takeInMemoryUrl(variantKey(itemId, normaliseVariant(variant)));
};

const isHeldInMemory = (key: string): boolean =>
    sharedObjectUrls.has(key) || sharedFileUrls.has(key);

// The in-memory URL for a key, taking a reference when it is a refcounted blob:
// URL. Releasing a file URL is a no-op, so callers treat both alike.
const takeInMemoryUrl = (key: string): string | undefined => {
    const entry = sharedObjectUrls.get(key);
    if (!entry) return sharedFileUrls.get(key);
    entry.refCount += 1;
    cancelZeroRefEviction(key);
    return entry.url;
};

// `LastUsed` only orders LRU eviction, so an hour's precision is plenty. The
// bumps are collected and written in one late batch: a write queued in front of
// the cover lookups of a cold start makes every one of them wait for it.
const TOUCH_INTERVAL_MS = 3_600_000;
const TOUCH_FLUSH_MS = 15_000;
const pendingTouches = new Map<string, [string, string]>();

const touchLastUsed = (row: CachedThumbnail): void => {
    if (Date.now() - (row.LastUsed ?? 0) <= TOUCH_INTERVAL_MS) return;
    if (pendingTouches.size === 0) {
        setTimeout(() => {
            const changes = { LastUsed: Date.now() };
            const updates = [...pendingTouches.values()].map((key) => ({ changes, key }));
            pendingTouches.clear();
            getActiveCacheDb()
                ?.thumbnails.bulkUpdate(updates as never)
                .catch((err) => logger.warn('[cache] LastUsed update failed', { error: err }));
        }, TOUCH_FLUSH_MS);
    }
    pendingTouches.set(variantKey(row.ItemId, row.Variant), [row.ItemId, row.Variant]);
};

// Sampled-logging counters. Hits fire on every render and a sweep fetches tens
// of thousands of covers; logging each one would flood the log.
let hitCount = 0;
let missCount = 0;

const LOG_SAMPLE = 50;

// Lookup-attempt diagnostic counter. Logs the first N resolver calls
// from anywhere (sweep + BaseImage) with hit / miss / no-id outcome
// so the user can verify the tracklist is actually hitting the cache
// for songs whose albums are cached. After this many attempts we stop
// logging to avoid spam.
let lookupAttempts = 0;
const LOOKUP_LOG_LIMIT = 25;

const emitWritten = (bytes: number): void => {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('feishin:thumbnail-written', { detail: { bytes } }));
    }
};

// ---------------------------------------------------------------------------
// Degraded-serve upgrade plumbing.
//
// Device evidence (2026-06-10): the fullscreen player asked for `fullScreen`
// while the connectivity signal said "unreachable"; the resolver served the
// only cached variant (a tiny `table` cover) and the surface settled on it
// FOREVER — `useNativeImage` keys on a stable request signature, so nothing
// ever re-resolved when connectivity recovered. The cache layer therefore
// remembers every degraded serve, regenerates the exact bucket when the
// network returns, announces the write (`feishin:thumbnail-upgraded`) so
// surfaces re-resolve, and invalidates the shared URL entry so the
// re-resolve mints the fresh blob instead of re-adopting the old one.
// ---------------------------------------------------------------------------

export const THUMBNAIL_UPGRADED_EVENT = 'feishin:thumbnail-upgraded';

interface DegradedServe {
    itemId: string;
    request: ImageRequest | string;
    variant: string;
}

// (item, variant) pairs a DISPLAY path served degraded (stale row,
// insufficient fallback, or an offline skip), with the request retained so
// the exact bucket can regenerate once the network allows. Cleared by the
// exact-bucket write (or its authoritative 404).
const degradedServes = new Map<string, DegradedServe>();

/**
 * Whether the most recent serve for this (item, variant) was DEGRADED (a
 * stale row or an under-sized substitute). Consumers use it at adoption time
 * to decide whether to arm the `feishin:thumbnail-upgraded` re-resolve.
 */
export const wasServedDegraded = (itemId: string, variant?: number | string): boolean =>
    degradedServes.has(variantKey(itemId, normaliseVariant(variant)));

const recordDegradedServe = (
    itemId: string,
    variant: string,
    request: ImageRequest | string,
): void => {
    degradedServes.set(variantKey(itemId, variant), { itemId, request, variant });
};

// Orphaned shared URLs: entries displaced from `sharedObjectUrls` by an
// upgrade while consumers still held references. Keyed by URL (the consumer
// passes its own URL on release) with the outstanding refcount; the last
// release schedules a grace-delayed revoke (the releasing consumer may still
// be PAINTING the URL while its replacement resolves).
const orphanedUrls = new Map<string, number>();

const releaseOrphanedUrl = (url: string): void => {
    const remaining = (orphanedUrls.get(url) ?? 1) - 1;
    if (remaining > 0) {
        orphanedUrls.set(url, remaining);
        return;
    }
    orphanedUrls.delete(url);
    setTimeout(() => {
        try {
            URL.revokeObjectURL(url);
        } catch {
            // Already revoked / invalid — nothing actionable.
        }
    }, ZERO_REF_GRACE_MS);
};

// A fresh exact-bucket row just landed: the in-memory shared entry (if any)
// now holds OUTDATED bytes. Displace it so the next peek/acquire mints from
// the fresh row; outstanding consumer references move to the orphan map.
const invalidateSharedThumbnail = (key: string): void => {
    sharedFileUrls.delete(key);
    const entry = sharedObjectUrls.get(key);
    if (!entry) return;
    sharedObjectUrls.delete(key);
    zeroRefSince.delete(key);
    if (entry.refCount <= 0) {
        try {
            URL.revokeObjectURL(entry.url);
        } catch {
            // Already revoked / invalid — nothing actionable.
        }
        return;
    }
    orphanedUrls.set(entry.url, entry.refCount);
};

// The exact bucket was just written (fresh fetch or background generate).
// Clear the degraded record, displace the now-outdated shared entry, and
// tell consumers to re-resolve.
const finishUpgrade = (itemId: string, variant: string): void => {
    const key = variantKey(itemId, variant);
    degradedServes.delete(key);
    invalidateSharedThumbnail(key);
    if (typeof window !== 'undefined') {
        window.dispatchEvent(
            new CustomEvent(THUMBNAIL_UPGRADED_EVENT, { detail: { itemId, variant } }),
        );
    }
};

// Degraded serves made while offline couldn't schedule their regenerate
// (the fetch was doomed). Flush them when connectivity returns.
subscribeIsOnline(() => {
    if (!getIsOnline() || degradedServes.size === 0) return;
    console.info('[image-variants] connectivity restored — regenerating degraded covers', {
        count: degradedServes.size,
    });
    for (const entry of degradedServes.values()) {
        imageVariantsInternals.scheduleVariantGenerate(entry.itemId, entry.variant, entry.request);
    }
});

export interface ResolveThumbnailOptions {
    // Internal flag used by resolveThumbnailWithBytes. When true the
    // resolver skips URL.createObjectURL so the sweep does not register
    // thousands of blob: URLs that are never revoked. Without this flag
    // each sweep item accumulated a live blob reference in the browser's
    // URL registry (the string was discarded but the registry held the
    // Blob), causing progressive memory growth that eventually triggered
    // frequent GC pauses and dropped throughput below 0.1 items/sec.
    _skipBlobUrl?: boolean;
    // Internal flag used by acquireThumbnailUrl. When true the resolver
    // stashes the resolved Blob on the shared hand-off slot (keyed by
    // itemId) so the acquire path can mint exactly ONE shared object URL.
    // Implies _skipBlobUrl semantics for the return value.
    _wantBlob?: boolean;
    // When set, the fetch is aborted when the signal fires. The cache
    // pipeline returns `undefined` (caller falls back to the raw URL).
    signal?: AbortSignal;
    // The pixel size this resolve should fetch and record (`0` = original).
    // The thumbnail sweep passes the exact per-variant px it baked into the
    // URL; without it the resolver derives the px from the live config in
    // download mode and falls back to MAX_CACHE_SIZE otherwise.
    targetPx?: number;
}

// Map a response content-type to the stored `Format`. In download mode we
// keep the server bytes as-is; only WebP and JPEG are distinguished for
// accounting (anything non-WebP is recorded as 'jpeg', which is by far the
// most common cover format servers emit).
const formatFromContentType = (contentType: string): 'jpeg' | 'webp' =>
    contentType.toLowerCase().includes('webp') ? 'webp' : 'jpeg';

// Whether the local cache can serve covers here. Gates the boot-race wait in
// `resolveThumbnail` and the cache-only placeholder. Only Jellyfin servers have
// a cache DB (and a sweep to fill it), and it needs IndexedDB; elsewhere the DB
// never opens and covers load straight from the server.
const isLocalCacheEnabled = (): boolean => {
    try {
        const server = useAuthStore.getState().currentServer;
        if (server && server.type !== ServerType.JELLYFIN) return false;
        if (useCacheStore.getState().cacheAvailable === false) return false;
        return useSettingsStore.getState().localCache?.enabled === true;
    } catch {
        return false;
    }
};

// Read the live variant config, falling back to the canonical defaults when
// the settings slice hasn't been seeded yet (fresh install / pre-migrate).
const getImageVariantsConfig = (): LocalCacheImageVariants => {
    try {
        return useSettingsStore.getState().localCache?.imageVariants ?? DEFAULT_IMAGE_VARIANTS;
    } catch {
        return DEFAULT_IMAGE_VARIANTS;
    }
};

// A "fallback-only" variant is intentionally NOT pre-cached and must be served
// from a nearest-larger cached sibling rather than fetched on its own (e.g. a
// disabled `header`/`sidebar` served from the cached `itemCard`). It's any
// DISABLED bounded variant. `fullScreen` is exempt: it's `enabled:false` by
// default yet must keep its lazy, on-demand fetch (the now-playing hi-res
// cover) — disabling it only means "don't bulk-sweep it", not "never fetch".
const isFallbackOnlyVariant = (variant: string): boolean => {
    if (variant === 'fullScreen') return false;
    const cfg = getImageVariantsConfig();
    return cfg.variants[variant as keyof typeof cfg.variants]?.enabled === false;
};

// Fingerprint of the live variant config. Stamped on every blob row at write
// time (`__cfgHash`) so the resolver can detect rows produced under an older
// config (a px / format / quality / mode change) and regenerate them lazily.
const currentConfigHash = (): string => variantConfigHash(getImageVariantsConfig());

// A cached blob row is stale when the parameters that shaped ITS pixels
// (mode / format / quality / its own variant px) no longer match the live
// config. Compared field-wise via `isRowHashStale`, NOT as a whole-hash
// string: a full-config compare invalidated every cached cover when an
// unrelated bit flipped (4cab184c7 toggled the DEFAULT fullScreen enabled
// flag and every pre-existing row went "stale" at once). Rows WITHOUT a
// stored hash (legacy / pre-staleness) are treated as fresh — regenerating
// every one on first access after an upgrade would stampede the network for
// no visible benefit.
const isStaleRow = (row: CachedThumbnail | undefined): boolean => {
    if (!row?.__cfgHash) return false;
    if (!row.Variant) return row.__cfgHash !== currentConfigHash();
    return isRowHashStale(row.__cfgHash, row.Variant, getImageVariantsConfig());
};

// A DISPLAY url straight from a row's BACKING, without loading bytes into JS: a
// file-backed row (fs — has Path, no inline Blob) returns its native file URL
// (Capacitor convertFileSrc) PLUS whether the row is stale, so the <img> paints
// with no base64 read, no createObjectURL, and no IndexedDB blob read. A STALE
// fs row still serves its file URL (serve-stale-while-revalidate) — the caller
// records a degraded serve + regenerates so it never base64-rehydrates a stale
// cover. idb rows (inline Blob) and non-Capacitor (no resolveUrl) return
// undefined — the caller uses the inline Blob path. Used by EVERY display
// cache-hit branch (gated task AND the in-flight cache-first branch).
const fsFileUrlForRow = (
    rawRow: CachedThumbnail | undefined,
): undefined | { fileUrl: string; stale: boolean } => {
    if (!rawRow?.Path || rawRow.Blob) return undefined;
    const fileUrl = nativeFileUrl(refForRow(rawRow));
    return fileUrl ? { fileUrl, stale: isStaleRow(rawRow) } : undefined;
};

// The px a resolve should fetch + record for `resolvedVariant`. An explicit
// `options.targetPx` (the sweep) wins; in download mode the lazy path derives
// the per-variant px from the live config so an 80px table bucket isn't
// fetched and stored at 1024px; everything else keeps the historical
// MAX_CACHE_SIZE behaviour (downscale mode fetches one large source).
const resolveTargetPx = (resolvedVariant: string, options?: ResolveThumbnailOptions): number => {
    if (typeof options?.targetPx === 'number') return options.targetPx;
    const cfg = getImageVariantsConfig();
    if (cfg.mode === 'download') {
        const px = cfg.variants[resolvedVariant as keyof typeof cfg.variants]?.px;
        if (typeof px === 'number') return px;
    }
    return MAX_CACHE_SIZE;
};

// Debounce window for background variant generation kicked off by a
// nearest-larger fallback hit. A list cell that shows a slightly-too-big
// cover schedules the exact-size variant once; rapid re-renders / re-scrolls
// for the same (item, variant) collapse into a single pending generate.
const GENERATE_DEBOUNCE_MS = 750;
const pendingGenerate = new Map<string, ReturnType<typeof setTimeout>>();

// Generates bypass the display gate (they must not compete with visible
// covers), so they get their own small FIFO: a reconnect replays every degraded
// serve of the session at once.
const GENERATE_CONCURRENCY = 3;
let generateQueue: DegradedServe[] = [];
let generatesRunning = 0;

const runGenerate = async ({ itemId, request, variant }: DegradedServe): Promise<void> => {
    // The exact cover may be cached already (an in-memory sibling was served
    // without asking the DB): then the surface only has to pick it up.
    const row = await getActiveCacheDb()?.thumbnails.get([itemId, variant]);
    if (row && (row.Blob || row.Path) && !isStaleRow(row)) {
        finishUpgrade(itemId, variant);
        return;
    }
    // Still recorded in `degradedServes`, so the next reconnect retries it.
    if (!getIsOnline()) return;
    console.info('[image-variants] background generate (fallback)', { itemId, variant });
    await resolveThumbnail(itemId, variant, request, { _skipBlobUrl: true });
};

const pumpGenerates = (): void => {
    while (generatesRunning < GENERATE_CONCURRENCY) {
        const job = generateQueue.shift();
        if (!job) return;
        generatesRunning += 1;
        void runGenerate(job)
            .catch((err) =>
                logger.warn('[image-variants] background generate failed', { error: err }),
            )
            .finally(() => {
                generatesRunning -= 1;
                pumpGenerates();
            });
    }
};

/**
 * Forget everything tied to the current server's covers. Called when the cache
 * switches servers, so queued regenerates aren't written into another DB.
 */
export const resetThumbnailSession = (): void => {
    for (const timer of pendingGenerate.values()) clearTimeout(timer);
    pendingGenerate.clear();
    generateQueue = [];
    degradedServes.clear();
    sharedFileUrls.clear();
};

/**
 * Schedule a background generate of the EXACT requested variant after a
 * nearest-larger fallback served a substitute. Debounced per (item, variant)
 * so scrolling doesn't queue redundant fetches. The generate re-enters
 * `resolveThumbnail` with `_skipBlobUrl` (no object URL minted) so the row is
 * persisted for the next render without touching the URL registry.
 *
 * Routed through `imageVariantsInternals` at the call site so tests can spy
 * on it without firing a real network request.
 */
export const scheduleVariantGenerate = (
    itemId: string,
    variant: string,
    request: ImageRequest | string,
): void => {
    // A fallback-only (disabled) variant is served from a larger cached sibling
    // and must NEVER be fetched on its own — skip the background regenerate that
    // would otherwise re-create it on browse (covers all three callers: the
    // fallback serve, the stale-serve revalidate, and the reconnect flush).
    if (isFallbackOnlyVariant(variant)) return;
    const key = variantKey(itemId, variant);
    const existing = pendingGenerate.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
        pendingGenerate.delete(key);
        generateQueue.push({ itemId, request, variant });
        pumpGenerates();
    }, GENERATE_DEBOUNCE_MS);
    pendingGenerate.set(key, timer);
};

// Indirection holder so internal callers (the resolver's fallback path) and
// test spies reference the SAME function binding. `vi.spyOn(internals, ...)`
// then intercepts the internal call (ESM live bindings would not).
export const imageVariantsInternals = {
    scheduleVariantGenerate,
};

// `px === 0` rows are originals — treat as infinitely large for the
// sufficiency comparison (mirrors variant-config's ordering rule).
const effectivePx = (px: number): number => (px === 0 ? Number.POSITIVE_INFINITY : px);

interface FallbackPick {
    // Exactly one of `blob` (idb sibling) / `fileUrl` (fs sibling — a native
    // convertFileSrc URL, never base64-loaded) is set.
    blob?: Blob;
    fileUrl?: string;
    // True when the picked row was produced under an older variant config.
    // The cache-first paint path refuses stale picks while ONLINE (the
    // staleness mechanic exists so config changes regenerate covers); when
    // offline a stale cover still beats a broken image.
    stale: boolean;
    // True when the served substitute is at least as large as the requested
    // variant (no upscaling) — the cache-first paint path serves these even
    // while online. Under-sized substitutes (`false`) are only served when
    // the network can't be trusted to do better.
    sufficient: boolean;
}

/**
 * On an exact-variant miss, look up the other variants already cached for
 * this item and return the nearest-larger one's blob so the surface renders
 * immediately instead of blocking on the raw URL. When a substitute is
 * served while online, schedule a debounced background generate of the exact
 * requested variant (offline it would just burn a doomed fetch). Returns
 * `undefined` when nothing usable is cached (caller falls back to the
 * network / raw URL).
 */

/**
 * Cache-ONLY: the best cached thumbnail for an item as a `data:` URL, or
 * null when nothing is cached. Built for consumers that hand the image to
 * NATIVE code (the Android media-notification plugin downloads artwork URLs
 * natively — a remote URL crashes the app offline, and blob:/object URLs are
 * renderer-only). Never touches the network. Prefers the largest variant
 * that stays under a transfer-friendly cap (base64 over the plugin bridge),
 * falling back to the smallest cached one for oversized originals.
 */
export const getCachedThumbnailDataUrl = async (itemId: string): Promise<null | string> => {
    const MAX_PREFERRED_BYTES = 500_000;
    const db = getActiveCacheDb();
    if (!db) return null;
    try {
        // Pick by stored byte size (`row.Size` is PIXELS) so only the chosen
        // file is read over the native bridge: the largest cover under the cap,
        // else the smallest one. An unreadable file falls through to the next.
        const candidates = (await db.thumbnails.where('ItemId').equals(itemId).toArray())
            .filter((row) => row.Blob || row.Path)
            .map((row) => ({ bytes: row.Blob?.size ?? row.ByteSize, row }))
            .sort((a, b) => {
                const aFits = a.bytes <= MAX_PREFERRED_BYTES;
                const bFits = b.bytes <= MAX_PREFERRED_BYTES;
                if (aFits !== bFits) return aFits ? -1 : 1;
                return aFits ? b.bytes - a.bytes : a.bytes - b.bytes;
            });
        let blob: Blob | undefined;
        for (const { row } of candidates) {
            blob = (await rehydrateRow(row)).Blob;
            if (blob) break;
        }
        if (!blob) return null;
        return await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
    } catch {
        return null;
    }
};

const resolveFallbackPick = async (
    itemId: string,
    requestedVariant: string,
    request: ImageRequest | string,
): Promise<FallbackPick | undefined> => {
    const db = getActiveCacheDb();
    if (!db) return undefined;
    try {
        // RAW rows — do NOT rehydrate (that base64-loads EVERY variant of the
        // item off disk). A file-backed sibling is served as a native file URL;
        // only an idb sibling yields an inline Blob.
        const rows = await db.thumbnails.where('ItemId').equals(itemId).toArray();
        const cached: Record<string, number> = {};
        const rowByVariant = new Map<string, CachedThumbnail>();
        for (const row of rows) {
            // A sibling counts only if it has BYTES — an inline Blob (idb) or a
            // file Path (fs). Negative-cache markers have neither, so they drop.
            if (row?.Variant && (row.Blob || row.Path)) {
                cached[row.Variant] = typeof row.Size === 'number' ? row.Size : 0;
                rowByVariant.set(row.Variant, row);
            }
        }
        if (rowByVariant.size === 0) return undefined;

        const cfg = getImageVariantsConfig();
        const pick = nearestLargerVariant(requestedVariant as VariantName, cached, cfg);
        if (!pick) return undefined;
        const pickedRow = rowByVariant.get(pick);
        if (!pickedRow) return undefined;

        const requestedPx = effectivePx(
            cfg.variants[requestedVariant as VariantName]?.px ?? MAX_CACHE_SIZE,
        );
        const sufficient = effectivePx(cached[pick] ?? 0) >= requestedPx;
        const stale = isStaleRow(pickedRow);

        console.info('[image-variants] fallback served nearest-larger variant', {
            itemId,
            requested: requestedVariant,
            served: pick,
            stale,
            sufficient,
        });
        // An under-sized or stale substitute is a DEGRADED serve — remember
        // it so the exact bucket regenerates (now, or on reconnect when
        // offline) and the surface gets the upgrade event.
        if (!sufficient || stale) {
            recordDegradedServe(itemId, requestedVariant, request);
        }
        // Kick off the exact-size variant in the background (debounced) so the
        // substitute is replaced by the real bucket on the next render. This is
        // intentionally UNCONDITIONAL for enabled variants: filling in the exact
        // (often smaller) size is the whole point of the multi-variant cache —
        // a dense table that fell back to a 300px cover should still get its
        // 80px row so it decodes a small bitmap next paint.
        if (getIsOnline()) {
            imageVariantsInternals.scheduleVariantGenerate(itemId, requestedVariant, request);
        }
        // fs sibling → native file URL (no base64 file read); idb → inline Blob.
        const fileUrl =
            pickedRow.Path && !pickedRow.Blob ? nativeFileUrl(refForRow(pickedRow)) : undefined;
        if (fileUrl) return { fileUrl, stale, sufficient };
        if (pickedRow.Blob) return { blob: pickedRow.Blob, stale, sufficient };
        return undefined;
    } catch (err) {
        console.warn('[image-variants] fallback lookup failed', {
            error: (err as Error)?.message ?? String(err),
            itemId,
            variant: requestedVariant,
        });
        return undefined;
    }
};

// Serve a fallback / substitute pick as a display result for resolveThumbnail's
// display paths. fs picks → the native file URL (rendered directly, no base64);
// idb picks → the inline Blob, stashed for the shared `acquireThumbnailUrl` path
// on `_wantBlob`, else minted into a per-call object URL. Returns the string to
// hand back (or the `rawUrl` sentinel for `_wantBlob`), or undefined when the
// pick has nothing usable.
const serveFallbackPick = (
    pick: { blob?: Blob; fileUrl?: string },
    dedupKey: string,
    rawUrl: string,
    wantBlob: boolean | undefined,
): string | undefined => {
    if (pick.fileUrl) {
        if (wantBlob) {
            lastResolvedFileUrl.set(dedupKey, pick.fileUrl);
            return rawUrl;
        }
        return pick.fileUrl;
    }
    if (pick.blob) {
        if (wantBlob) {
            lastResolvedBlob.set(dedupKey, pick.blob);
            return rawUrl;
        }
        return URL.createObjectURL(pick.blob);
    }
    return undefined;
};

/**
 * Resolve a thumbnail to a `blob:` URL backed by the local cache. Accepts
 * either a bare URL (legacy callers) or a full `ImageRequest` so the
 * Authorization header can ride along — on Capacitor / Android there are
 * no cookies, so without the header every Jellyfin image fetch 401s and
 * the Dexie table never gets populated.
 *
 * `variant` is the surface bucket (`table`, `itemCard`, `sidebar`, `header`,
 * `fullScreen`) the caller is rendering. Every Dexie read/write is keyed on
 * the compound `[itemId, variant]` (schema v11), so each surface holds its
 * own pre-sized cover, and in-flight dedup is per-variant — two cards
 * wanting the same bucket share one fetch while a different bucket of the
 * same item resolves independently. Legacy callers that still pass a numeric
 * display size collapse to the `fullScreen` (original) variant. Falls back to
 * the original URL whenever the cache is unavailable or any step fails.
 */
export const resolveThumbnail = async (
    itemId: string,
    variant: number | string,
    request: ImageRequest | string,
    options?: ResolveThumbnailOptions,
): Promise<string> => {
    const { credentials, headers, url } = normaliseRequest(request);
    // PERF instrumentation: a display resolve that takes >1s is the
    // "now-playing cover loads slowly at play-start" symptom. Time the
    // DB-ready wait, the concurrency-slot wait, and the total so the slow
    // phase shows up in device logs. (The JS sleep/rAF probes get starved by
    // the same main-thread block they try to measure, so this in-app timing is
    // the reliable signal.)
    const tStart = typeof performance !== 'undefined' ? performance.now() : 0;
    const wantsTiming = tStart > 0 && !options?._skipBlobUrl;
    let gateWaitMs = 0;
    // Display resolves briefly wait out the boot race: on a cold start the
    // lifecycle opens the DB in a post-mount effect, so the first wave of
    // covers used to see "no active DB" and fall straight to the network
    // even with everything cached. Only wait when the subsystem is actually
    // enabled (otherwise the DB never opens and every cover would stall the
    // full timeout). Sweep callers (`_skipBlobUrl`) only run once the
    // lifecycle is up, so they keep the synchronous check.
    let db =
        options?._skipBlobUrl || !isLocalCacheEnabled()
            ? getActiveCacheDb()
            : await awaitActiveCacheDb();
    // Cold-boot DB race, SECOND CHANCE. The bounded wait above (default 2s) can
    // still LOSE the race on a heavy cold boot: the lifecycle opens the active
    // DB in a post-mount effect, queued behind first-launch schema migrations
    // and the blocking first-sync gate, so the very first wave of home covers
    // can fire their resolve, time the wait out, and see no DB. Falling straight
    // to `return url` below makes `useNativeImage` settle on the `notcached`
    // placeholder (the cloud icon) — and because an ALREADY-cached cover
    // triggers NO sweep write, no `feishin:thumbnail-upgraded` event ever fires
    // to re-resolve it, so the cover stays blank until a scroll/re-render forces
    // a fresh resolve. So before giving up, wait ONCE MORE for the DB to
    // activate and redo the lookup against it. `awaitActiveCacheDb` returns
    // INSTANTLY when the DB is already active — zero added latency in the
    // common (warm) case, where the first wait already returned it and this
    // branch is skipped — and only blocks during the brief cold-boot window. It
    // times out gracefully, so a genuinely disabled or broken cache still falls
    // through to the miss / placeholder path rather than hanging. A real miss on
    // a now-ready DB still returns PENDING_SYNC_URL further down: this rescues
    // ONLY the "DB wasn't open yet" case, never a true miss. Re-checks
    // `isLocalCacheEnabled()` so an install where the settings slice only
    // reported enabled AFTER the first resolve still gets its wait.
    if (!db && !options?._skipBlobUrl && isLocalCacheEnabled()) {
        db = await awaitActiveCacheDb();
    }
    const dbWaitMs = wantsTiming ? Math.round(performance.now() - tStart) : 0;
    const resolvedVariant = normaliseVariant(variant);
    const dbKey: [string, string] = [itemId, resolvedVariant];
    const dedupKey = variantKey(itemId, resolvedVariant);
    if (!db) {
        if (options?._skipBlobUrl || !isLocalCacheEnabled()) return url;
        // Still opening: a placeholder, never the network. openCacheDb announces
        // the DB and waiting surfaces resolve again.
        if (options?._wantBlob) {
            lastResolvedPending.add(dedupKey);
            return url;
        }
        return PENDING_SYNC_URL;
    }

    const signal = options?.signal;
    if (signal?.aborted) return url;

    const wantsDisplayBlob = !options?._skipBlobUrl;

    let existing = inFlight.get(dedupKey);
    if (existing && !wantsDisplayBlob && displayTasks.has(existing)) existing = undefined;
    if (existing) {
        // A DISPLAY resolve must NOT block on the in-flight task when the cache
        // can paint now. That task may be a background GENERATE fetching the
        // exact bucket over the network (up to the 20s timeout); `await
        // existing` pinned the now-playing / miniplayer cover on a skeleton for
        // those seconds even though the album art was already in Dexie — a
        // collision with the table-bucket generate (the "miniplayer art loads
        // slowly" report). Serve the cached cover (exact-fresh, else the
        // nearest-larger fallback) IMMEDIATELY; the in-flight generate still
        // completes and upgrades the surface. Sweep/generate callers
        // (`_skipBlobUrl`) keep the original dedup — they WANT to share the
        // in-flight fetch, not paint.
        if (wantsDisplayBlob) {
            const rawRow = await db.thumbnails.get(dbKey);
            // FS fast path on the in-flight branch too: a file-backed cover
            // renders from its native file URL with no base64 rehydrate / no
            // createObjectURL. Without this the virtualized album/artist grids —
            // which prefetch covers, so a display resolve collides with an
            // in-flight resolve here — served every fs cover as a base64 blob.
            const fileInfo = fsFileUrlForRow(rawRow);
            if (fileInfo) {
                if (fileInfo.stale) {
                    // Serve-stale-while-revalidate (see the gated fast path).
                    recordDegradedServe(itemId, resolvedVariant, request);
                    if (getIsOnline()) {
                        imageVariantsInternals.scheduleVariantGenerate(
                            itemId,
                            resolvedVariant,
                            request,
                        );
                    }
                } else {
                    rememberFileUrl(dedupKey, fileInfo.fileUrl);
                }
                if (options?._wantBlob) {
                    lastResolvedFileUrl.set(dedupKey, fileInfo.fileUrl);
                    return url;
                }
                return fileInfo.fileUrl;
            }
            const cachedRow = await rehydrateRow(rawRow);
            if (cachedRow?.Blob && !isStaleRow(cachedRow)) {
                if (options?._wantBlob) {
                    lastResolvedBlob.set(dedupKey, cachedRow.Blob);
                    return url;
                }
                return URL.createObjectURL(cachedRow.Blob);
            }
            const fallbackNow = await resolveFallbackPick(itemId, resolvedVariant, request);
            if (fallbackNow) {
                const served = serveFallbackPick(fallbackNow, dedupKey, url, options?._wantBlob);
                if (served !== undefined) return served;
            }
        }
        const inflightStart = typeof performance !== 'undefined' ? performance.now() : 0;
        const result = await existing;
        if (wantsDisplayBlob && inflightStart) {
            const inflightMs = Math.round(performance.now() - inflightStart);
            if (inflightMs > 800) {
                console.warn('[image-variants] display resolve awaited in-flight task', {
                    itemId,
                    ms: inflightMs,
                    variant: resolvedVariant,
                });
            }
        }
        // The in-flight DISPLAY resolve may have settled to a file-backed cover
        // (fs fast path) — serve that file URL rather than dropping to the
        // fallback / raw URL below.
        if (result.fileUrl) {
            if (options?._wantBlob) {
                lastResolvedFileUrl.set(dedupKey, result.fileUrl);
                return url;
            }
            if (options?._skipBlobUrl) return url;
            return result.fileUrl;
        }
        if (result.blob) {
            // Honor the caller's blob-delivery mode here too. Previously a
            // `_wantBlob` acquire (or a `_skipBlobUrl` sweep/generate call)
            // that collided with an in-flight task for the same (item,
            // variant) minted an object URL that nobody adopted — the
            // acquire path then fell back to the RAW network URL while the
            // orphan URL pinned the Blob in the registry forever.
            if (options?._wantBlob) {
                lastResolvedBlob.set(dedupKey, result.blob);
                return url;
            }
            if (options?._skipBlobUrl) return url;
            return URL.createObjectURL(result.blob);
        }
        // Exact miss for a render path — try the nearest-larger cached variant
        // before giving up to the raw URL.
        if (wantsDisplayBlob) {
            const fallback = await resolveFallbackPick(itemId, resolvedVariant, request);
            if (fallback) {
                const served = serveFallbackPick(fallback, dedupKey, url, options?._wantBlob);
                if (served !== undefined) return served;
            }
            if (result.noArtwork) {
                if (options?._wantBlob) {
                    lastResolvedNoArt.add(dedupKey);
                    return url;
                }
                return NO_ARTWORK_URL;
            }
        }
        // Not cached yet (sync-only): placeholder for a display resolve, stash
        // for the shared-acquire path; the sweep populates it. _skipBlobUrl
        // (sweep) and cache-disabled installs keep the raw URL.
        if (!options?._skipBlobUrl && isLocalCacheEnabled()) {
            if (options?._wantBlob) lastResolvedPending.add(dedupKey);
            else return PENDING_SYNC_URL;
        }
        return url;
    }

    const gated = wantsDisplayBlob;
    const task = (async (): Promise<ResolverResult> => {
        if (signal?.aborted) return { blob: undefined, bytes: 0 };
        // FS fast path — BEFORE the concurrency gate. A file-backed cache hit is
        // a fast db.get + convertFileSrc (no network), so it must NOT queue
        // behind the 8 network slots. Gating it meant a grid of fs covers — with
        // the slots held by slow misses fetching/generating — blew past the
        // consumer's 5s cache cap and fell back to a raw-URL fetch → blob URL
        // instead of the native file URL. idb rows / web / electron fall through.
        if (wantsDisplayBlob) {
            const fastRow = await db.thumbnails.get(dbKey);
            const fast = fsFileUrlForRow(fastRow);
            if (fast) {
                if (fast.stale) {
                    // Serve-stale-while-revalidate for fs: paint the file URL now
                    // (no base64 rehydrate) and regenerate the exact bucket in the
                    // background, so a config change still refreshes the cover.
                    recordDegradedServe(itemId, resolvedVariant, request);
                    if (getIsOnline()) {
                        imageVariantsInternals.scheduleVariantGenerate(
                            itemId,
                            resolvedVariant,
                            request,
                        );
                    }
                } else {
                    rememberFileUrl(dedupKey, fast.fileUrl);
                    if (fastRow) touchLastUsed(fastRow);
                }
                recordStat('blobHit');
                return { blob: undefined, bytes: 0, fileUrl: fast.fileUrl };
            }
        }
        // Display-path resolves wait for a concurrency slot; the sweep
        // (_skipBlobUrl) bypasses the gate (it has its own worker pool).
        const tSlot = wantsTiming ? performance.now() : 0;
        if (gated) await acquireResolveSlot();
        if (wantsTiming) gateWaitMs = Math.round(performance.now() - tSlot);
        try {
            if (signal?.aborted) return { blob: undefined, bytes: 0 };
            const row = await rehydrateRow(await db.thumbnails.get(dbKey));
            // Early-attempt diagnostic — logs what the resolver is
            // being asked to look up and whether the cache hit.
            // Bounded so it doesn't spam.
            if (lookupAttempts < LOOKUP_LOG_LIMIT) {
                lookupAttempts += 1;
                console.info('[image-variants] resolver lookup', {
                    attempt: lookupAttempts,
                    found: Boolean(row),
                    hasBlob: Boolean(row?.Blob),
                    isMissMarker: Boolean(row && !row.Blob && row.MissAt),
                    itemId,
                    urlPath: (() => {
                        try {
                            return new URL(url).pathname;
                        } catch {
                            return '<unparseable>';
                        }
                    })(),
                    variant: resolvedVariant,
                });
            }
            if (row) {
                if (row.Blob && isStaleRow(row)) {
                    if (wantsDisplayBlob) {
                        // Serve-stale-while-revalidate: a stale-config row is
                        // still a perfectly good cover. Paint it INSTANTLY and
                        // regenerate the exact bucket in the background —
                        // dropping the hit to block on a refetch made every
                        // page visit visibly re-load its covers against a slow
                        // server.
                        console.info('[image-variants] stale variant served, regenerating', {
                            itemId,
                            variant: resolvedVariant,
                        });
                        recordDegradedServe(itemId, resolvedVariant, request);
                        if (getIsOnline()) {
                            imageVariantsInternals.scheduleVariantGenerate(
                                itemId,
                                resolvedVariant,
                                request,
                            );
                        }
                        recordStat('blobHit');
                        return { blob: row.Blob, bytes: 0 };
                    }
                    // Sweep / background-generate path: refetch in-line — this
                    // IS the regeneration that replaces the stale row.
                    console.info('[image-variants] stale variant, regenerating', {
                        itemId,
                        variant: resolvedVariant,
                    });
                } else if (row.Blob) {
                    touchLastUsed(row);
                    hitCount += 1;
                    recordStat('blobHit');
                    if (hitCount % LOG_SAMPLE === 0) {
                        console.info('[image-variants] thumbnail hits', { total: hitCount });
                    }
                    return { blob: row.Blob, bytes: 0 };
                }
                const missAt = row.MissAt ?? 0;
                const nowMs = Date.now();
                // Per-row freshness: a SOFT miss (first 404, MissCount 1) goes
                // stale in 30 min and falls through to a refetch; a promoted
                // HARD miss (>= 2) is authoritative for 7 days.
                if (nowMs - missAt < missTtlMs(row.MissCount)) {
                    // CONTRADICTION GUARD: a 404 marker for THIS variant while
                    // a SIBLING variant of the same item holds a real blob is
                    // bogus (flaky proxy / load-shed 404 during a bad server
                    // window) — the artwork demonstrably exists. Bust the
                    // marker and refetch instead of feeding the surface the
                    // no-artwork placeholder for the 7-day marker TTL
                    // (device, 2026-06-10: fullscreen player showed the
                    // placeholder while the miniplayer had the cover).
                    const sibling = await db.thumbnails
                        .where('ItemId')
                        .equals(itemId)
                        .toArray()
                        // A real cached cover is either an inline Blob (idb) or
                        // a file Path (fs backend); negative-cache markers have
                        // neither.
                        .then((rows) => rows.some((r) => Boolean(r?.Blob || r?.Path)))
                        .catch(() => false);
                    if (sibling) {
                        console.info('[image-variants] 404 marker contradicted by sibling blob', {
                            itemId,
                            variant: resolvedVariant,
                        });
                        // Fall through to refetch (success replaces the
                        // marker; a genuine re-404 rewrites it).
                    } else {
                        touchLastUsed(row);
                        recordStat('missMarkerHit');
                        return { blob: undefined, bytes: 0, noArtwork: true };
                    }
                }
                // Stale miss (or contradicted marker): fall through to refetch.
            }

            // Cache-first paint path. The exact bucket missed, but a cover
            // that is already in Dexie beats a network round-trip:
            //  - a larger-or-equal cached variant is served unconditionally
            //    (no quality loss, zero network in the paint path);
            //  - while offline/unreachable, ANY cached variant is served
            //    (an upscaled cover beats a hung fetch or a broken image).
            // Sweep / background-generate resolves (`_skipBlobUrl`) are
            // excluded — their entire job is to persist the exact bucket.
            if (wantsDisplayBlob) {
                // Cache-first paint (user directive: cover → album art →
                // placeholder). A cover already in Dexie — in ANY variant —
                // always beats a loading skeleton or an on-demand network
                // round-trip. `resolveFallbackPick` returns the nearest-LARGER
                // cached variant (else the largest smaller one, upscaled - so
                // any cached cover for the item wins) and ALREADY records a degraded serve +
                // schedules regeneration of the exact bucket when its pick is
                // stale or under-sized, so we serve it UNCONDITIONALLY and the
                // exact size upgrades silently.
                //
                // The previous gate refused a stale-but-cached sibling while
                // online (only `sufficient && !stale`, or anything offline) and
                // fell through to a network fetch — so a now-playing cover whose
                // `table` bucket wasn't swept but whose `itemCard` WAS (served
                // stale) skeletoned and re-fetched: the "miniplayer album art
                // doesn't load" report. A stale album cover is still the album
                // cover; paint it now, refresh in the background.
                const fallback = await resolveFallbackPick(itemId, resolvedVariant, request);
                if (fallback) {
                    recordStat('blobHit');
                    return fallback.fileUrl
                        ? { blob: undefined, bytes: 0, fileUrl: fallback.fileUrl }
                        : { blob: fallback.blob, bytes: 0 };
                }
                // Genuinely nothing cached for this item in any variant. Offline:
                // bail without a doomed fetch (a hung LAN host burns the full 20s
                // timeout per attempt); the surface shows a placeholder and
                // repaints on reconnect. Recorded degraded so the bucket fetches
                // when connectivity returns.
                if (!getIsOnline()) {
                    recordDegradedServe(itemId, resolvedVariant, request);
                    return { blob: undefined, bytes: 0 };
                }
                // Fallback-only (disabled) variant with nothing cached: never
                // fetch it on its own — record degraded and bail.
                if (isFallbackOnlyVariant(resolvedVariant)) {
                    recordDegradedServe(itemId, resolvedVariant, request);
                    return { blob: undefined, bytes: 0 };
                }
                // Cache-only display path: an enabled bounded variant with
                // nothing cached for this item at all. Do NOT fetch the remote
                // on demand — that's the "covers feel remote-downloaded even when
                // cached" bug. In a sync-only app the sweep populates every
                // bounded cover; record a degraded serve so finishUpgrade()
                // repaints this cell when its row lands, and return no blob → the
                // consumer paints a placeholder (PENDING_SYNC_URL), never the
                // network. `fullScreen` is exempt (the lazy hi-res now-playing
                // cover is never bulk-swept, so it keeps fetching below). Cache
                // disabled → fall through to the legacy fetch.
                if (isLocalCacheEnabled() && resolvedVariant !== 'fullScreen') {
                    recordDegradedServe(itemId, resolvedVariant, request);
                    return { blob: undefined, bytes: 0 };
                }
            }

            const targetPx = resolveTargetPx(resolvedVariant, options);
            const fetchUrl = rewriteUrlToVariantSize(url, targetPx);
            // Manual AbortController + setTimeout for the per-fetch
            // 20s timeout. `AbortSignal.timeout()` and
            // `AbortSignal.any()` are recent (2023) APIs that aren't
            // universally implemented in Android WebView versions —
            // the user reported workers stuck for 30+ minutes on a
            // single item, which means the previous timeout was a
            // no-op on their device. The manual pattern is supported
            // by every fetch-capable runtime.
            const fetchController = new AbortController();
            let timedOut = false;
            const timeoutId = setTimeout(() => {
                timedOut = true;
                fetchController.abort();
            }, 20_000);
            // Forward the caller's abort signal too.
            const upstreamAbort = signal ? () => fetchController.abort() : undefined;
            if (signal && upstreamAbort) {
                if (signal.aborted) fetchController.abort();
                else signal.addEventListener('abort', upstreamAbort);
            }
            let res: Response;
            try {
                res = await fetch(fetchUrl, {
                    credentials,
                    headers,
                    signal: fetchController.signal,
                });
            } catch (err) {
                if (timedOut) {
                    consecutiveImageTimeouts += 1;
                    console.warn('[image-variants] thumbnail fetch timed out', {
                        consecutiveTimeouts: consecutiveImageTimeouts,
                        itemId,
                        variant: resolvedVariant,
                    });
                    // A 20s stall is a transport-level hang (LAN host gone,
                    // VPN dropped), not an HTTP error. But ONE slow cover isn't
                    // proof the server is gone — only flip the combined
                    // connectivity signal after a streak of consecutive
                    // timeouts with no intervening response. Below the
                    // threshold we just fail this item and move on; the streak
                    // resets the moment any cover responds.
                    if (consecutiveImageTimeouts >= IMAGE_TIMEOUT_LATCH_THRESHOLD) {
                        markServerUnreachable();
                    }
                    recordStat('failed');
                    return { blob: undefined, bytes: 0 };
                }
                if ((err as Error)?.name === 'AbortError') {
                    return { blob: undefined, bytes: 0 };
                }
                console.warn('[image-variants] thumbnail fetch threw', {
                    error: (err as Error)?.message ?? String(err),
                    errorName: (err as Error)?.name,
                    hasAuthHeader: Boolean(headers?.Authorization),
                    itemId,
                });
                recordStat('failed');
                return { blob: undefined, bytes: 0 };
            } finally {
                clearTimeout(timeoutId);
                if (signal && upstreamAbort) {
                    signal.removeEventListener('abort', upstreamAbort);
                }
            }
            // Any HTTP response (even an error status) means the server is
            // reachable again — image stalls flip the shared connectivity
            // signal to "unreachable", so image SUCCESSES must flip it back
            // (axios traffic alone may be sparse while covers sweep). A
            // response also breaks any timeout streak.
            consecutiveImageTimeouts = 0;
            markServerReachable();
            if (!res.ok) {
                if (res.status === 404) {
                    // A 404 is NOT necessarily authoritative. A load-shedding /
                    // overloaded Jellyfin SILENTLY 404s covers that exist (zero
                    // 5xx in its logs); the old code wrote a hard 7-day "no
                    // artwork" marker on every one (~46k false markers in an
                    // hour, observed on-device). So a 404 is now a SOFT miss by
                    // default (short TTL, re-checked next sweep) and only
                    // PROMOTES to a hard marker on a repeat 404. Deliberately
                    // NOT noteOk() here — a 404 must not reset the 5xx streak
                    // that isServerStressed() reads.
                    const stressed = isServerStressed();
                    // Sibling-contradiction guard: if another variant of this
                    // item already holds real bytes the artwork demonstrably
                    // exists, so this 404 is a lie. Only worth the query when
                    // the server is stressed — on a healthy server a 404 for a
                    // genuinely artless item is the common case and stays
                    // query-free.
                    const siblingHasBytes =
                        stressed && db === getActiveCacheDb()
                            ? await db.thumbnails
                                  .where('ItemId')
                                  .equals(itemId)
                                  .toArray()
                                  .then((rows) => rows.some((r) => Boolean(r?.Blob || r?.Path)))
                                  .catch(() => false)
                            : false;
                    if (stressed || siblingHasBytes) {
                        // SUPPRESS: write no marker and report a TRANSIENT
                        // result so the unit is retried once the server
                        // recovers. A false 404 under stress must never become
                        // a week-long placeholder.
                        console.info('[image-variants] 404 suppressed under server stress', {
                            itemId,
                            variant: resolvedVariant,
                        });
                        recordStat('failed');
                        return { blob: undefined, bytes: 0, noArtwork: false };
                    }
                    if (db === getActiveCacheDb()) {
                        try {
                            // Promote on repeat: a soft miss (MissCount 1) ages
                            // out in 30 min (missTtlMs); a second 404 bumps it
                            // to >= 2 → the full 7-day hold.
                            //
                            // Atomic read-modify-write (Change 2): the MissCount
                            // bump is a get-then-put increment. A concurrent 404
                            // for the SAME (item, variant) — the sweep and this
                            // lazy resolve racing each other — could otherwise
                            // both read MissCount=1 and both write MissCount=2,
                            // losing the promotion to the 7-day hard marker. One
                            // rw transaction serializes the increment so a repeat
                            // 404 always advances the count. Behaviour is
                            // otherwise identical.
                            await db.transaction('rw', db.thumbnails, async () => {
                                const existing = await db.thumbnails.get(dbKey);
                                const missCount = (existing?.MissCount ?? 0) + 1;
                                await db.thumbnails.put({
                                    __cachedAt: Date.now(),
                                    Blob: undefined,
                                    ByteSize: 0,
                                    Etag: undefined,
                                    ItemId: itemId,
                                    LastUsed: Date.now(),
                                    MissAt: Date.now(),
                                    MissCount: missCount,
                                    Size: targetPx,
                                    Variant: resolvedVariant,
                                });
                            });
                            recordStat('missWrite');
                            // Marker written — the degraded serve is as upgraded
                            // as it will get for now.
                            degradedServes.delete(variantKey(itemId, resolvedVariant));
                        } catch (err) {
                            console.warn('[image-variants] thumbnail miss-write failed', {
                                error: (err as Error)?.message,
                                itemId,
                                variant: resolvedVariant,
                            });
                        }
                    }
                    // SOFT/HARD marker now exists — surface the placeholder now;
                    // the short TTL re-checks a soft miss on the next sweep.
                    return { blob: undefined, bytes: 0, noArtwork: true };
                }
                // Non-404 error. Feed the server-health signal (noteRateLimit
                // now self-filters: 429/5xx build the streak and may arm the
                // pool cooldown, everything else no-ops) and retry — the
                // artwork may well exist.
                noteRateLimit(res.status, res.headers.get('retry-after'));
                console.warn('[image-variants] thumbnail HTTP error', {
                    hasAuthHeader: Boolean(headers?.Authorization),
                    itemId,
                    status: res.status,
                });
                recordStat('failed');
                return { blob: undefined, bytes: 0, noArtwork: false };
            }

            // Authoritative success — resets the rate-limit 5xx streak.
            noteOk();
            const contentType = res.headers.get('content-type') ?? '';
            const contentLengthHeader = res.headers.get('content-length');
            const blob = await res.blob();
            if (signal?.aborted) return { blob: undefined, bytes: 0 };
            if (db !== getActiveCacheDb()) return { blob: undefined, bytes: 0 };

            // Diagnostic: a large cover under 1 KB is almost certainly a
            // placeholder, an error page read as a blob, or the server ignoring
            // the requested size. Small variants are legitimately tiny (an 80px
            // table cover is 2-3 KB), so only large requests are checked;
            // targetPx 0 means the original.
            if ((targetPx === 0 || targetPx >= 300) && blob.size < 1024) {
                console.warn('[cache] suspiciously small thumbnail', {
                    blobBytes: blob.size,
                    contentLengthHeader,
                    contentType,
                    itemId,
                    requestedSize: targetPx,
                    urlHost: (() => {
                        try {
                            return new URL(fetchUrl).host;
                        } catch {
                            return 'unparseable';
                        }
                    })(),
                    urlPath: (() => {
                        try {
                            const u = new URL(fetchUrl);
                            return u.pathname + u.search;
                        } catch {
                            return '<unparseable>';
                        }
                    })(),
                });
            }

            await putThumbnail(
                db,
                {
                    __cachedAt: Date.now(),
                    __cfgHash: currentConfigHash(),
                    Etag: res.headers.get('etag') ?? undefined,
                    Format: formatFromContentType(contentType),
                    ItemId: itemId,
                    LastUsed: Date.now(),
                    MissAt: undefined,
                    Size: targetPx,
                    Variant: resolvedVariant,
                },
                blob,
            );
            finishUpgrade(itemId, resolvedVariant);
            missCount += 1;
            recordStat('fetched', blob.size);
            if (missCount % LOG_SAMPLE === 1) {
                console.info('[image-variants] thumbnail fetched', {
                    bytes: blob.size,
                    itemId,
                    missesSoFar: missCount,
                    variant: resolvedVariant,
                });
            }
            return { blob, bytes: blob.size };
        } catch (err) {
            if ((err as Error)?.name === 'AbortError') return { blob: undefined, bytes: 0 };
            console.warn('[image-variants] thumbnail fetch failed', {
                error: (err as Error)?.message ?? String(err),
                errorName: (err as Error)?.name,
                itemId,
                variant: resolvedVariant,
            });
            recordStat('failed');
            return { blob: undefined, bytes: 0 };
        } finally {
            if (gated) releaseResolveSlot();
            if (wantsTiming) {
                const totalMs = Math.round(performance.now() - tStart);
                if (totalMs > 1000) {
                    console.warn('[image-variants] slow display resolve', {
                        dbWaitMs,
                        gateWaitMs,
                        itemId,
                        totalMs,
                        variant: resolvedVariant,
                    });
                }
            }
        }
    })();

    // Release the dedup entry on EVERY exit path (the fs fast path and the
    // early abort return before the try/finally above), but only if it is
    // still ours.
    inFlight.set(dedupKey, task);
    if (wantsDisplayBlob) displayTasks.add(task);
    void task.finally(() => {
        if (inFlight.get(dedupKey) === task) inFlight.delete(dedupKey);
    });
    const result = await task;

    // FS fast path: a native file URL (convertFileSrc) renders directly — no
    // blob, no createObjectURL. `_wantBlob` (the shared-acquire path) stashes
    // it so acquireThumbnailUrl returns it verbatim; a plain display caller
    // returns it as the <img> src.
    if (result.fileUrl && wantsDisplayBlob) {
        if (options?._wantBlob) {
            lastResolvedFileUrl.set(dedupKey, result.fileUrl);
            return url;
        }
        return result.fileUrl;
    }

    // On an exact-variant miss for a render path, serve the nearest-larger
    // cached variant (and schedule the exact one in the background) so the
    // surface never blocks on / re-fetches the full-res original mid-scroll.
    // The sweep / background-generate path (`_skipBlobUrl`) is excluded to
    // avoid pointless fallback work and re-scheduling loops.
    let displayBlob = result.blob;
    let displayFileUrl: string | undefined;
    if (!displayBlob && wantsDisplayBlob) {
        const fbPick = await resolveFallbackPick(itemId, resolvedVariant, request);
        if (fbPick) {
            displayFileUrl = fbPick.fileUrl;
            displayBlob = fbPick.blob;
        }
    }

    if (options?._wantBlob) {
        // Hand the Blob (or fs file URL) off to acquireThumbnailUrl, which mints
        // exactly one shared object URL for a blob or returns a file URL as-is.
        // Return the raw URL as a sentinel — the acquire path keys off the stash.
        if (displayFileUrl) lastResolvedFileUrl.set(dedupKey, displayFileUrl);
        else if (displayBlob) lastResolvedBlob.set(dedupKey, displayBlob);
        else if (result.noArtwork) lastResolvedNoArt.add(dedupKey);
        // Not cached yet (sync-only): stash so the acquire path surfaces
        // PENDING_SYNC_URL instead of the raw URL.
        else if (isLocalCacheEnabled()) lastResolvedPending.add(dedupKey);
        return url;
    }
    if (options?._skipBlobUrl) return url;
    if (displayFileUrl) return displayFileUrl;
    if (displayBlob) return URL.createObjectURL(displayBlob);
    // Authoritative no-artwork (404 / negative cache) with nothing usable
    // cached: tell the consumer NOT to retry the raw URL.
    if (result.noArtwork) return NO_ARTWORK_URL;
    // Cache enabled but nothing cached yet (sync-only): a placeholder, never
    // the network. The sweep populates it and finishUpgrade() repaints. Only a
    // cache-disabled install falls back to the raw remote URL.
    return isLocalCacheEnabled() ? PENDING_SYNC_URL : url;
};

/**
 * Resolve a thumbnail AND report the byte size that landed in Dexie.
 * Used by the thumbnail sweep — does NOT create a `blob:` URL because
 * the sweep doesn't render anything; the inner task returns the raw
 * Blob and we just throw it away. (Each `BaseImage` consumer creates
 * its own URL via `resolveThumbnail`, with independent revoke
 * lifecycles, so the sweep can't break a concurrent render.)
 */
export const resolveThumbnailWithBytes = async (
    itemId: string,
    variant: number | string,
    request: ImageRequest | string,
    options?: ResolveThumbnailOptions,
): Promise<{ bytes: number; noArtwork?: boolean; url: string }> => {
    const { credentials, headers, url } = normaliseRequest(request);
    const db = getActiveCacheDb();
    if (!db) return { bytes: 0, url };

    const resolvedVariant = normaliseVariant(variant);
    const dedupKey = variantKey(itemId, resolvedVariant);

    const signal = options?.signal;
    if (signal?.aborted) return { bytes: 0, url };

    // Share the in-flight task with `resolveThumbnail`. If the task
    // hasn't started yet, kick it off; both APIs end up awaiting the
    // same per-variant inFlight entry. Reading only `result.bytes` means we
    // never createObjectURL on this path, so the sweep can no longer
    // leak per-item blob URLs.
    const current = inFlight.get(dedupKey);
    if (!current || displayTasks.has(current)) {
        // Pass _skipBlobUrl so resolveThumbnail does not call
        // URL.createObjectURL — the returned string is discarded but the
        // browser URL registry would hold the Blob indefinitely, causing
        // progressive heap growth during the sweep (hundreds of MB after
        // ~1k thumbnails → GC pressure → throughput collapses to <0.1/s).
        void resolveThumbnail(
            itemId,
            resolvedVariant,
            { cacheKey: url, credentials, headers, url },
            { ...options, _skipBlobUrl: true },
        );
    }
    const task = inFlight.get(dedupKey);
    if (!task) return { bytes: 0, url };
    const result = await task;
    // Surface `noArtwork` so the sweep can tell an AUTHORITATIVE miss (fresh
    // 404 / negative-cache marker — safe to mark the unit done) apart from a
    // TRANSIENT failure (timeout / network drop — `bytes: 0` with no
    // `noArtwork`), which must be retried rather than recorded as a permanent
    // skip. Without this both look identical (`bytes: 0`) and a network blip
    // mid-sweep silently strands items as "no artwork" for the rest of the run.
    return { bytes: result.bytes, noArtwork: result.noArtwork, url };
};

// Bridge the refcounted shared-URL cache into the shared `useNativeImage`
// hook. Registered eagerly at module load so the first `<ItemImage>` mount
// can reuse object URLs across remounts during scroll instead of churning
// one blob: URL per mount. The hook falls back to the per-call resolver
// when this isn't registered (e.g. the shared bundle imported outside the
// renderer), so registration is purely additive.
// Pick the best IN-MEMORY sibling variant for a cross-variant peek: the
// smallest cached variant that is at least as large as the requested one
// (downscales cleanly), or — when nothing larger is held — the largest
// smaller variant (an upscale, still far better than a blank placeholder).
// Only considers variants currently live in `sharedObjectUrls`, so the result
// can be served SYNCHRONOUSLY with no Dexie round-trip. This is what makes the
// fullScreen now-playing cover (never bulk-swept → always an exact miss) paint
// instantly from the album's already-in-memory itemCard cover.
// Remembered file URLs (Android) are left out: a list would put its 80px covers
// under every page header, while the async lookup finds the best file at once.
const pickInMemorySiblingVariant = (
    itemId: string,
    requestedVariant: string,
): string | undefined => {
    const prefix = `${itemId}::`;
    const cfg = getImageVariantsConfig();
    const reqPx = effectivePx(cfg.variants[requestedVariant as VariantName]?.px ?? MAX_CACHE_SIZE);
    let largerName: string | undefined;
    let largerPx = Number.POSITIVE_INFINITY;
    let smallerName: string | undefined;
    let smallerPx = -1;
    for (const key of sharedObjectUrls.keys()) {
        if (!key.startsWith(prefix)) continue;
        const v = key.slice(prefix.length);
        if (v === requestedVariant) continue;
        const px = effectivePx(cfg.variants[v as VariantName]?.px ?? 0);
        if (px >= reqPx) {
            if (px < largerPx) {
                largerPx = px;
                largerName = v;
            }
        } else if (px > smallerPx) {
            smallerPx = px;
            smallerName = v;
        }
    }
    return largerName ?? smallerName;
};

/**
 * Acquiring cross-variant peek. Exact in-memory hit first; otherwise the best
 * in-memory sibling (see `pickInMemorySiblingVariant`). On a sibling serve it
 * records a degraded serve AND schedules the exact-variant background generate,
 * so the surface upgrades to the real size when it lands (and the bucket is
 * cached for next time — the user's "acquire + write the bigger one" ask).
 * Returns the served URL plus the variant it was taken under; the consumer
 * MUST release by THAT variant (a sibling, not necessarily the requested one).
 */
export const peekBestSharedThumbnailUrl = (
    itemId: string,
    variant: number | string | undefined,
    request: ImageRequest | string,
): undefined | { url: string; variant: string } => {
    const want = normaliseVariant(variant);
    const exact = takeInMemoryUrl(variantKey(itemId, want));
    if (exact) return { url: exact, variant: want };
    const sibling = pickInMemorySiblingVariant(itemId, want);
    if (!sibling) return undefined;
    const url = takeInMemoryUrl(variantKey(itemId, sibling));
    if (!url) return undefined;
    // A cross-variant serve is degraded: remember it and generate the exact
    // bucket so the surface upgrades AND the bucket is cached for next time.
    // Scheduled offline too: the exact row may simply not be in memory yet.
    recordDegradedServe(itemId, want, request);
    imageVariantsInternals.scheduleVariantGenerate(itemId, want, request);
    return { url, variant: sibling };
};

/**
 * Non-acquiring twin of `peekBestSharedThumbnailUrl` for the synchronous
 * render-time initial paint: returns the URL the acquiring peek WOULD serve,
 * without touching refcounts or scheduling work. The resolve effect then
 * acquires the proper reference. Undefined when nothing is in memory.
 */
export const probeBestSharedThumbnailUrl = (
    itemId: string,
    variant?: number | string,
): undefined | { url: string; variant: string } => {
    const want = normaliseVariant(variant);
    const variantHeld = isHeldInMemory(variantKey(itemId, want))
        ? want
        : pickInMemorySiblingVariant(itemId, want);
    if (!variantHeld) return undefined;
    const key = variantKey(itemId, variantHeld);
    const url = sharedObjectUrls.get(key)?.url ?? sharedFileUrls.get(key);
    return url ? { url, variant: variantHeld } : undefined;
};

// The probe is the non-acquiring membership check used by `<BaseImage>` to
// skip its debounce/viewport gating when the cover would paint synchronously.
// Cross-variant aware: an in-memory sibling makes the cover peekable too.
const hasThumbnailUrl = (itemId: string, variant?: number | string): boolean => {
    const want = normaliseVariant(variant);
    if (isHeldInMemory(variantKey(itemId, want))) return true;
    return pickInMemorySiblingVariant(itemId, want) !== undefined;
};

registerThumbnailUrlCache(
    acquireThumbnailUrl,
    releaseThumbnailUrl,
    peekBestSharedThumbnailUrl,
    hasThumbnailUrl,
    probeBestSharedThumbnailUrl,
);

// Degraded-serve probe: lets `useNativeImage` arm its upgrade re-resolve
// when the blob it just adopted was a stale/under-sized substitute.
registerThumbnailDegradedProbe(wasServedDegraded);
