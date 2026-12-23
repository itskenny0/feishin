import { useEffect } from 'react';

import type { EntityType } from './types';

import { reconcileVolumeHealth } from './backends/active-backend';
import { isCacheAvailable } from './capability';
import {
    awaitActiveCacheDb,
    closeCacheDb,
    deleteCacheDb,
    getActiveCacheDb,
    getLastOpenError,
    type LibraryCacheDb,
    resetCacheDb,
    setActiveCacheDb,
} from './db';
import { reclaimDbFiles, scheduleEvict } from './eviction';
import { resetThumbnailSession, resolveThumbnail } from './images';
import { runIntegrityCheck } from './integrity';
import { isLibraryResyncFlag, scheduleLibraryResyncOnce } from './library-resync-once';
import { startWorker } from './mutations';
import { refreshOfflineAvailability, refreshOfflineStats } from './offline-media';
import { offlineManager } from './offline/manager';
import { runWhenIdle } from './run-when-idle';
import { resetSearchIndexes } from './search';
import { clearAllSnapshots, dropSnapshotsForServer } from './snapshot';
import { useCacheActions, useCacheStore } from './store';
import { cancelHydration, hydrate } from './sync';

import { registerReachabilityProbe } from '/@/renderer/lib/network-status';
import { useAuthStore, useSettingsStore } from '/@/renderer/store';
import { getServerUrl } from '/@/renderer/utils/normalize-server-url';
import { registerThumbnailResolver } from '/@/shared/components/image/use-native-image';
import { toast } from '/@/shared/components/toast/toast';

// Per-session de-dup so the "Cache unavailable" toast fires once per
// (serverId, userId) rather than re-firing on every effect re-run.
let lastToastedErrorKey: string | undefined;
const toastCorruptedOnce = (key: string): void => {
    if (lastToastedErrorKey === key) return;
    lastToastedErrorKey = key;
    toast.error({
        autoClose: 8000,
        message: 'Local cache database is corrupted. Go to Settings → Library sync to reset it.',
        title: 'Cache unavailable',
    });
};

// Auto-reset a hard-broken DB at most once per (serverId, userId) per session so
// a failed schema upgrade self-heals instead of stranding the user on the manual
// "go reset in Settings" toast. A second failure for the same key falls through
// to the toast, so we never loop.
const autoResetAttempted = new Set<string>();

// Bridge the renderer-only thumbnail cache into the shared `useNativeImage`
// hook. Registered eagerly at module load so even the first `<ItemImage>`
// mount during boot has a chance to hit Dexie.
registerThumbnailResolver(resolveThumbnail);

// Self-healing reachability probe for the offline latch (see
// network-status.markServerUnreachable). When a streak of image timeouts (or an
// axios transport error) latches the combined signal "offline", every cache
// sweep parks and stops issuing requests — so nothing would ever clear the
// latch. This probe pings the current server's liveness endpoint on an interval
// while latched and clears it on the first response. ANY HTTP response (even
// 401/404/500) proves reachability; only a transport throw means still-down.
// Registered here (not in network-status) so that leaf module stays free of
// api/auth imports. The closure reads the live currentServer each tick.
registerReachabilityProbe(async () => {
    const server = useAuthStore.getState().currentServer;
    // The address API requests use: the remote one when the user prefers it.
    const base = getServerUrl(server)?.replace(/\/+$/, '');
    if (!server || !base) return false;
    const url = server.type === 'jellyfin' ? `${base}/System/Ping` : `${base}/rest/ping.view`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    try {
        await fetch(url, { method: 'GET', signal: controller.signal });
        return true;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
});

// One-shot cleanup flag, stored per-DB in the syncMeta table. NOT a real
// EntityType — cast at the two call sites below so the union stays honest
// everywhere else.
const MISS_PURGE_FLAG = 'thumbnailsMissPurge_v1';

/**
 * One-shot purge of FALSE negative-cache markers left by the old resolver.
 *
 * Background: against a load-shedding Jellyfin the resolver wrote ~46k hard
 * "no artwork" markers from SILENT 404s for covers that actually exist, each
 * with a flat 7-day TTL — so the UI showed placeholders for a week. The
 * soft-miss model (cache/sync/miss-ttl + the isServerStressed gate) fixes
 * FUTURE 404s, but the markers already on disk must be deleted so the next
 * sweep / lazy load re-fetches them under the new gate.
 *
 * Deliberately NOT a Dexie version migration (that would block DB-open and
 * risk a whole-store drop if it threw). Instead a syncMeta-flagged one-shot
 * that runs once per DB at lifecycle startup, in chunked SEPARATE
 * transactions so it never stalls boot. Deletes ONLY pure negative markers
 * (MissAt set, zero bytes, no Blob/Path) — a successful cover write clears
 * MissAt, so no real cover carries a live MissAt and nothing real is at risk.
 */
const runThumbnailMissPurgeOnce = async (db: LibraryCacheDb): Promise<void> => {
    try {
        const already = await db.syncMeta.get(MISS_PURGE_FLAG as EntityType);
        if (already) return;
        // Collect candidate keys via the MissAt index (skips the row store /
        // blobs entirely), then read the small marker rows in chunks to verify
        // each is a PURE negative marker before deleting.
        const candidateKeys = (await db.thumbnails.where('MissAt').above(0).primaryKeys()) as [
            string,
            string,
        ][];
        let deleted = 0;
        const CHUNK = 500;
        // The boot sequence re-opens the SAME-server DB (a fresh Dexie instance
        // with the same name), so an identity check (db !== getActiveCacheDb())
        // aborts the purge after a single chunk once the re-open lands during a
        // yield. Key on the db NAME instead: re-fetch the active instance each
        // chunk and bail only on a genuine server switch (name change) or a
        // closed DB.
        const targetName = db.name;
        for (let i = 0; i < candidateKeys.length; i += CHUNK) {
            const active = getActiveCacheDb();
            if (!active || active.name !== targetName) return;
            const slice = candidateKeys.slice(i, i + CHUNK);
            const rows = await active.thumbnails.bulkGet(slice);
            const toDelete: [string, string][] = [];
            for (let j = 0; j < rows.length; j += 1) {
                const r = rows[j];
                // Pure negative marker only: MissAt set, no bytes, no blob, no
                // file path. (A real cover never carries a live MissAt.)
                if (r && (r.MissAt ?? 0) > 0 && r.ByteSize === 0 && !r.Blob && !r.Path) {
                    toDelete.push(slice[j]);
                }
            }
            if (toDelete.length > 0) {
                await active.thumbnails.bulkDelete(toDelete);
                deleted += toDelete.length;
            }
            // Yield between chunks so the purge never monopolises the single
            // IndexedDB worker / main thread during boot.
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        const finalDb = getActiveCacheDb();
        if (!finalDb || finalDb.name !== targetName) return;
        console.info('[cache] thumbnail miss-purge: cleared false 404 markers', {
            candidates: candidateKeys.length,
            deleted,
        });
        // Set the flag last so a crash mid-purge re-runs the (idempotent) pass.
        await finalDb.syncMeta.put({
            EntityType: MISS_PURGE_FLAG as EntityType,
            hydrationState: 'none',
            lastFullSyncAt: undefined,
            lastSweepAt: undefined,
            nextStartIndex: undefined,
            pausedUntil: undefined,
            totalCount: undefined,
        });
    } catch (err) {
        console.warn('[cache] thumbnail miss-purge failed', err);
    }
};

const restoreCounts = async (
    db: LibraryCacheDb,
    actions: ReturnType<typeof useCacheActions>,
): Promise<void> => {
    try {
        // Blob thumbnails = all rows minus miss markers. Both counts are
        // index-only; a .filter().count() would load every Blob.
        const [albums, artists, songs, playlists, favorites, genres, totalThumbs, missThumbs] =
            await Promise.all([
                db.albums.count(),
                db.artists.count(),
                db.songs.count(),
                db.playlists.count(),
                db.favorites.count(),
                db.genres.count(),
                db.thumbnails.count(),
                db.thumbnails.where('MissAt').above(0).count(),
            ]);
        // A server switch while counting must not stamp these on the new one.
        if (db !== getActiveCacheDb()) return;
        const thumbnails = totalThumbs - missThumbs;
        const counts = { albums, artists, favorites, genres, playlists, songs, thumbnails };
        for (const [entity, count] of Object.entries(counts)) {
            actions.setEntityCount(entity as EntityType, count);
        }
        console.info('[cache] lifecycle: restored counts', counts);
    } catch (err) {
        console.warn('[cache] lifecycle: restore counts failed', err);
    }
};

/**
 * Mount-once renderer hook that wires the Dexie-backed cache to the
 * current auth-store server. Its main jobs, one per effect:
 *
 *  1. Probes IndexedDB capability once at startup and writes the result
 *     into `useCacheStore.cacheAvailable`.
 *  2. On `currentServer` changes, opens the matching `(serverId, userId)`
 *     Dexie DB, updates `useCacheStore.activeServer`, kicks the mutation
 *     queue worker so any queued writes drain on cold start.
 *  3. On `currentServer` changes, checks whether any fully-hydrated entity
 *     is more than 24 hours stale and, if so, triggers a fresh full
 *     hydration automatically.
 *  4. Subscribes to the `feishin:server-deleted` window event so the
 *     matching Dexie DB is dropped when the user removes a server.
 *
 * The effects short-circuit when `localCache.enabled !== true` so the
 * subsystem stays inert while disabled. Flipping the toggle off cleanly closes
 * the active DB; flipping it back on re-runs every effect because `enabled`
 * is in their dep arrays.
 */
export const useCacheLifecycle = (): void => {
    // Primitive fields only: updateServer() stores a fresh currentServer object
    // on every write (e.g. `{ isAdmin }` on each authenticated launch), which
    // would otherwise tear down and re-run the per-server jobs below.
    const serverId = useAuthStore((s) => s.currentServer?.id);
    const serverType = useAuthStore((s) => s.currentServer?.type);
    const serverUserId = useAuthStore((s) => s.currentServer?.userId);
    const enabled = useSettingsStore((s) => s.localCache?.enabled === true);
    const actions = useCacheActions();

    // Job 0 — wire the offline-download manager's post-change hook to a stats
    // refresh so a settled/removed target updates the aggregate + availability
    // immediately. Done at runtime (not module load) to avoid a circular-import
    // TDZ, and without the manager statically importing the stats module.
    useEffect(() => {
        offlineManager.setOnChanged(() => refreshOfflineStats());
    }, []);

    // Job 1 — capability probe (runs once on first mount).
    useEffect(() => {
        if (!enabled) {
            console.info('[cache] lifecycle: subsystem disabled (enabled !== true)');
            actions.setCacheAvailable(false);
            return;
        }
        let cancelled = false;
        console.info('[cache] lifecycle: probing IndexedDB');
        isCacheAvailable()
            .then((available) => {
                if (cancelled) return;
                console.info('[cache] lifecycle: capability', { available });
                actions.setCacheAvailable(available);
            })
            .catch((err) => {
                if (cancelled) return;
                console.warn('[cache] lifecycle: capability probe failed', err);
                actions.setCacheAvailable(false);
            });
        return () => {
            cancelled = true;
        };
    }, [actions, enabled]);

    // Job 1b — Android storage-volume health. Re-enumerates volumes and pushes
    // the active backend's availability into the store on mount and whenever
    // the app returns to the foreground, so a removed/reinserted SD card flips
    // the offline-availability gate + banner. No-op on the idb backend (always
    // available), so non-Android platforms pay one cheap call.
    useEffect(() => {
        if (!enabled) return;
        void reconcileVolumeHealth();
        const onVisible = (): void => {
            if (document.visibilityState === 'visible') void reconcileVolumeHealth();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [enabled]);

    // Job 2 — open/close DB on currentServer change.
    useEffect(() => {
        if (!enabled) {
            // Read the previously-active server straight from the auth store
            // so that signing-out-then-disabling still finds the right Dexie
            // DB to close. Using React closure here would miss the case where
            // the user signed out between renders (Bug 8).
            const prevServer = useAuthStore.getState().currentServer;
            console.info('[cache] lifecycle: subsystem disabled (enabled !== true)', {
                hadPrevServer: Boolean(prevServer),
            });
            // Cancel any in-flight hydration sweep BEFORE closing the DB so
            // the sweep doesn't keep writing to a closed handle (Bug 2).
            cancelHydration('subsystem disabled');
            // Wipe in-memory caches so a re-enable starts fresh and we don't
            // replay stale snapshot/search data from before the toggle.
            clearAllSnapshots();
            resetSearchIndexes();
            actions.setActiveServer(undefined);
            if (prevServer?.type === 'jellyfin' && prevServer.userId) {
                void closeCacheDb(prevServer.id, prevServer.userId).catch((err) =>
                    console.warn('[cache] lifecycle: closeCacheDb on disable failed', err),
                );
            }
            return;
        }
        // Jellyfin-only. For non-Jellyfin servers (or no server) the
        // cache stays inactive - and the previous server's DB must stop being
        // the active one, or every cache reader keeps serving its rows.
        const currentServer = useAuthStore.getState().currentServer;
        if (!serverId || serverType !== 'jellyfin' || !currentServer) {
            actions.setActiveServer(undefined);
            void setActiveCacheDb(undefined, undefined);
            console.info('[cache] lifecycle: no jellyfin server active');
            return;
        }
        const userId = serverUserId;
        if (!userId) {
            console.warn(
                '[cache] lifecycle: current jellyfin server has no userId; cache inactive',
            );
            actions.setActiveServer(undefined);
            void setActiveCacheDb(undefined, undefined);
            return;
        }

        let cancelled = false;
        let cancelCountRestore: (() => void) | undefined;

        // Everything that follows a usable DB, whether it opened normally or
        // was just re-created by an integrity / open-failure reset.
        const activate = (db: LibraryCacheDb): void => {
            actions.setActiveServer({ serverId, userId });
            // Kick the mutation worker so any queued writes drain on
            // cold start.
            void startWorker();
            // Re-check the quota cap in a while: it may have changed between
            // sessions, and covers cached since need a first measurement.
            scheduleEvict();
            // Seed the offline-media aggregate stats + availability index
            // from Dexie so the settings panel, the download banner, and
            // the green "available offline" indicators reflect what's
            // already on disk immediately after a cold start.
            void refreshOfflineStats();
            void refreshOfflineAvailability();
            // Auto-resume any pending/interrupted offline downloads (queued
            // targets + crash residue) now that the DB is open.
            void offlineManager.resumePersisted();
            // One-shot: backfill db.songs metadata for downloads made before
            // metadata was persisted at download time, so the "Available
            // offline" view stops undercounting.
            void offlineManager.healSongMeta();
            // One-shot: clear the ~46k false 404 markers the old resolver
            // wrote against a load-shedding server, so the next sweep
            // re-fetches them under the new soft-miss + stress gate.
            // syncMeta-flagged → runs once per DB, never blocks boot.
            void runThumbnailMissPurgeOnce(db);
            // One-shot: re-sync albums, artists + songs once so rows written
            // by an older version get the fields and artist kinds that a
            // delta sync never adds. syncMeta-flagged.
            void scheduleLibraryResyncOnce(db, currentServer);
            // Restore hydration states and entity counts, which live in memory
            // only, or the dashboard shows "0 / none" after every restart. The
            // states come from a tiny table and drive the gate and banner, so
            // they load now; the counts walk whole tables and wait until the
            // first covers are painted.
            void (async () => {
                try {
                    const metas = await db.syncMeta.toArray();
                    if (cancelled) return;
                    for (const meta of metas) {
                        // Skip non-entity one-shot flag rows (e.g. the
                        // miss-purge marker, the offline song-meta heal
                        // flag) - they aren't hydration state.
                        const et = meta.EntityType as string;
                        if (
                            et === MISS_PURGE_FLAG ||
                            isLibraryResyncFlag(et) ||
                            et === 'offlineSongMetaHeal_v1'
                        ) {
                            continue;
                        }
                        actions.setHydrationState(meta.EntityType, meta.hydrationState);
                    }
                } catch (err) {
                    console.warn('[cache] lifecycle: restore hydration failed', err);
                }
            })();
            cancelCountRestore = runWhenIdle(() => void restoreCounts(db, actions), 5_000);
        };

        console.info('[cache] lifecycle: opening db', { serverId, userId });
        setActiveCacheDb(serverId, userId)
            .then(async (db) => {
                if (cancelled) return;
                if (!db) {
                    console.warn('[cache] lifecycle: db unavailable for', { serverId, userId });
                    actions.setActiveServer(undefined);
                    // If the open failed because a schema upgrade or IndexedDB-
                    // level fault tripped, try to self-heal ONCE: wipe the broken
                    // DB and re-open clean (the SyncGate then re-blocks and re-
                    // syncs). Only if that fails too do we fall back to the manual
                    // "go reset in Settings" toast.
                    const openErr = getLastOpenError();
                    const key = `${serverId}:${userId}`;
                    if (openErr && !autoResetAttempted.has(key)) {
                        autoResetAttempted.add(key);
                        console.warn('[integrity] open failed; auto-resetting once', { serverId });
                        try {
                            useSettingsStore.getState().actions.clearFirstSyncComplete(serverId);
                            await resetCacheDb(serverId, userId);
                            const fresh = await setActiveCacheDb(serverId, userId);
                            if (cancelled) return;
                            if (!fresh) throw new Error('reopen after auto-reset failed');
                            console.info('[integrity] auto-reset reopened clean DB', { serverId });
                            activate(fresh);
                        } catch (err) {
                            console.warn('[integrity] auto-reset failed; manual toast', err);
                            toastCorruptedOnce(key);
                        }
                        return;
                    }
                    if (openErr) toastCorruptedOnce(key);
                    return;
                }
                console.info('[cache] lifecycle: db ready', { serverId, userId });
                // Integrity verification: detect cross-store drift / stale
                // syncMeta and heal (background re-sync) or hard-reset (re-gate)
                // BEFORE seeding counts. On a reset the runner wipes + re-opens
                // the DB and clears the first-sync flag, so the SyncGate re-blocks
                // and re-syncs; the old `db` handle is closed, so activation
                // continues on the fresh one.
                let activeDb: LibraryCacheDb | undefined = db;
                try {
                    const verdict = await runIntegrityCheck(db, currentServer);
                    if (cancelled) return;
                    if (verdict.action === 'reset') {
                        console.info('[cache] lifecycle: integrity reset complete', { serverId });
                        activeDb = getActiveCacheDb();
                    }
                } catch (err) {
                    console.warn('[cache] lifecycle: integrity check failed', err);
                }
                if (activeDb) activate(activeDb);
            })
            .catch((err) => {
                if (cancelled) return;
                console.warn('[cache] lifecycle: db open failed', err);
                actions.setActiveServer(undefined);
            });

        // Capture `serverId` so the cleanup closure (running on the NEXT
        // render) can drop snapshots scoped to what was *previously* active.
        const previousServerId = serverId;
        return () => {
            cancelled = true;
            cancelCountRestore?.();
            // Bug 3 — the in-flight hydration sweep was writing to the
            // previous server's DB. Cancel it before the next effect run
            // swaps the active DB to a different server.
            cancelHydration('lifecycle cleanup');
            // The next server's library is described anew. This also drops the
            // row, sort and search caches, which follow `activeServer`.
            actions.resetServerState();
            // Bug 3 — drop the snapshot map entries for the previous server
            // so that server-A's query data never bleeds into server-B's
            // placeholderData reads on the next mount.
            dropSnapshotsForServer(previousServerId);
            resetThumbnailSession();
            console.info('[cache] lifecycle: cleanup for previous server', {
                previousServerId,
            });
            // We intentionally don't close on currentServer change — the
            // user may switch back. Closure on actual deleteServer is
            // handled by Job 5; closure on opt-out is handled by the
            // disabled branch above.
        };
    }, [actions, enabled, serverId, serverType, serverUserId]);

    // Job 4 — daily auto-resync: if any fully-hydrated entity is more than
    // 24 hours stale, trigger a fresh full hydration once on mount.
    useEffect(() => {
        if (!enabled) {
            console.info('[cache] lifecycle: subsystem disabled (enabled !== true)');
            return;
        }
        if (!serverId || serverType !== 'jellyfin') return;

        let cancelled = false;
        let cancelResync: (() => void) | undefined;
        void (async () => {
            try {
                // Await the DB so the daily auto-resync isn't silently skipped
                // by the boot race: at mount getActiveCacheDb() can be null
                // before the DB finishes opening, and this effect (deps:
                // [serverId, serverType, enabled]) never re-runs to retry - so the
                // resync would never fire.
                const db = await awaitActiveCacheDb(15_000);
                if (!db || cancelled) return;
                const rows = await db.syncMeta.toArray();
                if (cancelled) return;
                const fullRows = rows.filter(
                    (r) => r.hydrationState === 'full' && (r.lastFullSyncAt ?? 0) > 0,
                );
                if (fullRows.length === 0) {
                    console.info(
                        '[cache] lifecycle: no full-hydrated entities; auto-resync skipped',
                    );
                    return;
                }
                const oldest = Math.min(...fullRows.map((r) => r.lastFullSyncAt ?? 0));
                const ageMs = Date.now() - oldest;
                const oneDayMs = 24 * 60 * 60 * 1000;
                // User can turn off the on-startup re-sync (WHAT is synced is
                // mandatory; only this automatic refresh is optional).
                const resyncOnStartup =
                    useSettingsStore.getState().localCache?.resyncOnStartup !== false;
                if (!resyncOnStartup) {
                    console.info('[cache] lifecycle: startup re-sync disabled by setting');
                } else if (ageMs > oneDayMs) {
                    // Not during the first seconds: a full pass hits the
                    // network and the DB while the first page still paints.
                    cancelResync = runWhenIdle(() => {
                        const server = useAuthStore.getState().currentServer;
                        if (server?.id !== serverId) return;
                        // hydrate() aborts a run in flight (an integrity heal,
                        // a manual sync). The next launch retries.
                        if (useCacheStore.getState().sweep) return;
                        // After "Continue anyway" the gate's background runner
                        // is already hydrating; a second call would abort it.
                        if (
                            useSettingsStore.getState().localCache?.firstSyncComplete?.[serverId]
                                ?.partial === true
                        ) {
                            return;
                        }
                        console.info(
                            '[cache] lifecycle: oldest full sync stale, auto re-hydrating',
                            {
                                ageHours: Math.round(ageMs / (60 * 60 * 1000)),
                                oldestAt: oldest,
                            },
                        );
                        // Then pull songs newly added to offline targets
                        // (playlist/album grew) since the last daily pass.
                        void hydrate(server, 'full').then(() => {
                            if (!cancelled) void offlineManager.refreshTargets();
                        });
                    }, 20_000);
                } else {
                    console.info('[cache] lifecycle: full sync still fresh', {
                        ageHours: Math.round(ageMs / (60 * 60 * 1000)),
                    });
                }
            } catch (err) {
                console.warn('[cache] lifecycle: auto-resync check failed', err);
            }
        })();

        return () => {
            cancelled = true;
            cancelResync?.();
        };
    }, [enabled, serverId, serverType]);

    // Job 5 — listen for the server-delete event.
    useEffect(() => {
        if (!enabled) {
            console.info('[cache] lifecycle: subsystem disabled (enabled !== true)');
            return;
        }
        const handler = (e: Event) => {
            const detail = (e as CustomEvent<{ serverId: string; userId: string }>).detail;
            if (!detail?.serverId || !detail?.userId) return;
            console.info('[cache] lifecycle: server deleted, dropping db', detail);
            deleteCacheDb(detail.serverId, detail.userId, reclaimDbFiles).catch((err) =>
                console.warn('[cache] lifecycle: deleteCacheDb failed', err),
            );
        };
        if (typeof window !== 'undefined') {
            window.addEventListener('feishin:server-deleted', handler);
            return () => window.removeEventListener('feishin:server-deleted', handler);
        }
        return undefined;
    }, [enabled]);
};
