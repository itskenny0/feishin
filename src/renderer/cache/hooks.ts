import type { InfiniteData, QueryFunctionContext, QueryKey } from '@tanstack/react-query';

import { hashKey, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import type { LibraryCacheDb } from './db';
import type { EntityType } from './types';

import { awaitActiveCacheDb, getActiveCacheDbFor } from './db';
import { isMusicFolderScopeActive, isMusicFolderScopedKey } from './music-folder-scope';
import { readSnapshot, writeSnapshot } from './snapshot';
import { useCacheStore } from './store';
import { consumeRevalidateThrottle, shouldRevalidateFromNetwork } from './sync-first';

import { perfLog, perfNow, perfQueryKey } from '/@/renderer/lib/perf-log';
import { queryClient } from '/@/renderer/lib/react-query';
import { useAuthStore } from '/@/renderer/store/auth.store';
import { ServerType } from '/@/shared/types/domain-types';

const activeDb = (serverId: string | undefined): LibraryCacheDb | undefined =>
    serverId && useCacheStore.getState().cacheAvailable === true
        ? getActiveCacheDbFor(serverId)
        : undefined;

// The current server, if the query is addressed to it: every key of a cached
// query names its server.
const currentServerOf = (key: QueryKey): string | undefined => {
    const id = useAuthStore.getState().currentServer?.id;
    return id && key.includes(id) ? id : undefined;
};

// Awaitable version of activeDb() for async queryFn paths (cachedSwr). When
// the cache subsystem is still initializing (capability probe in flight, or
// DB.open() not yet complete) this waits up to 3 s before
// giving up and returning undefined so the cold network path takes over.
// Returns immediately when the DB is already open, when cacheAvailable=false, or
// when `serverId` never opens a DB: only Jellyfin has a library sync, and only
// the current server's DB is active.
export const waitForActiveDb = (
    serverId: string | undefined,
): Promise<LibraryCacheDb | undefined> => {
    const immediate = activeDb(serverId);
    if (immediate !== undefined) return Promise.resolve(immediate);

    const available = useCacheStore.getState().cacheAvailable;
    if (available === false) return Promise.resolve(undefined);

    const server = useAuthStore.getState().currentServer;
    if (server?.id !== serverId || server?.type !== ServerType.JELLYFIN || !server.userId) {
        return Promise.resolve(undefined);
    }

    return new Promise((resolve) => {
        const finish = () => {
            clearTimeout(timer);
            unsub();
            resolve(activeDb(serverId));
        };
        const finishIfSettled = () => {
            if (useCacheStore.getState().cacheAvailable === false || activeDb(serverId)) finish();
        };
        const timer = setTimeout(finish, 3000);
        const unsub = useCacheStore.subscribe(finishIfSettled);
        // Opening the DB writes nothing to the store, and the boot integrity
        // check runs between the open and the next store write.
        void awaitActiveCacheDb(3000).then(finishIfSettled);
    });
};

// Reads the entity count for the given entity type from the in-memory snapshot
// map first (fastest), falling back to the Zustand store's entityCounts which
// is populated as each sweep page completes. Used as the `initialData` factory
// for listCount queries so that navigating to a library surface after a sweep
// doesn't suspend on a DB read — the store count is already in memory.
export const readEntityCountFallback = (key: QueryKey, entity: EntityType): number | undefined => {
    const snap = readSnapshot<number>(key);
    if (snap !== undefined) return snap;
    if (isMusicFolderScopeActive()) return undefined;
    // Without this server's DB the counts still describe the previous one.
    if (!activeDb(currentServerOf(key))) return undefined;
    const storeCount = useCacheStore.getState().entityCounts[entity];
    return storeCount && storeCount > 0 ? storeCount : undefined;
};

// The per-queryKey revalidate throttle lives in `./sync-first` now (so the
// explicit-refresh path can clear it without an import cycle). The local
// alias keeps the call sites below readable.
const shouldRevalidate = consumeRevalidateThrottle;

// Sentinel returned by remote() when the network call fails and we want
// the cold path to resolve with a known-empty value (so Suspense doesn't
// hang and the consumer's offline-safe render path can take over). We
// use `null` rather than an entity-shaped empty because non-list queries
// (detail / count / info) have a sensible null state.
const isLikelyNetworkError = (err: unknown): boolean => {
    const name = (err as Error)?.name;
    const message = (err as Error)?.message ?? '';
    if (name === 'AbortError') return false;
    return (
        name === 'TypeError' ||
        name === 'NetworkError' ||
        /network|fetch|offline|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i.test(message)
    );
};

// Cold fetches that lost the COLD_NETWORK_TIMEOUT_MS race but are still in
// flight (their late result will be adopted), counted per query hash. A
// surface that rendered its null fallback reads this to show "still loading"
// instead of a hard error, and to offer a retry only once nothing is pending.
const lateColdFetches = new Map<string, number>();
const lateListeners = new Set<() => void>();

const trackLateFetch = (queryKey: QueryKey, adoption: Promise<unknown>): void => {
    const hash = hashKey(queryKey);
    const notify = () => lateListeners.forEach((listener) => listener());
    lateColdFetches.set(hash, (lateColdFetches.get(hash) ?? 0) + 1);
    notify();
    void adoption.finally(() => {
        const left = (lateColdFetches.get(hash) ?? 1) - 1;
        if (left > 0) lateColdFetches.set(hash, left);
        else lateColdFetches.delete(hash);
        notify();
    });
};

export const isColdFetchPending = (queryKey: QueryKey): boolean =>
    lateColdFetches.has(hashKey(queryKey));

const subscribeLateFetches = (listener: () => void): (() => void) => {
    lateListeners.add(listener);
    return () => {
        lateListeners.delete(listener);
    };
};

export const useColdFetchPending = (queryKey: QueryKey): boolean =>
    useSyncExternalStore(subscribeLateFetches, () => isColdFetchPending(queryKey));

/**
 * Snapshot-only SWR runner for queries that don't have a Dexie table to
 * fall back on (sidecar lists, etc.). Same shape as `cachedSwr` minus
 * the Dexie hooks. Cold network failures resolve with `null` (cast to
 * TData) so Suspense ends and offline-safe consumers see an empty
 * state instead of a thrown error.
 */
export const snapshotSwr = async <TData>(args: {
    ctx: QueryFunctionContext;
    queryKey: QueryKey;
    remote: (ctx: QueryFunctionContext) => Promise<TData>;
}): Promise<TData> => {
    const { ctx, queryKey, remote } = args;

    const cached = readSnapshot<TData>(queryKey);
    if (cached !== undefined) {
        // NOTE: deliberately NOT gated through `shouldRevalidateFromNetwork`.
        // Snapshot-only surfaces have no Dexie rows behind them, so the sync
        // sweep never refreshes them — suppressing the revalidate here would
        // freeze them permanently. Sync-first only applies where the sweep
        // owns freshness.
        if (shouldRevalidate(queryKey)) {
            void (async () => {
                try {
                    const fresh = await remote(ctx);
                    writeSnapshot(queryKey, fresh);
                    queryClient.setQueryData(queryKey, fresh);
                } catch (err) {
                    if ((err as Error)?.name !== 'AbortError') {
                        console.info('[cache] background revalidate failed', queryKey, err);
                    }
                }
            })();
        }
        return cached;
    }

    // Cold-path hard timeout. On Capacitor WebView offline, `fetch()` can hang
    // indefinitely instead of throwing. Race against an 8s timeout so the
    // queryFn always settles — otherwise an awaiting caller (e.g. the "feeling
    // lucky" button's fetchQuery) is stuck forever. On timeout, fall back to a
    // snapshot if one exists, else null.
    const COLD_NETWORK_TIMEOUT_MS = 8_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const fallback = (): TData => {
        const snap = readSnapshot<TData>(queryKey);
        return (snap !== undefined ? snap : null) as TData;
    };
    const timeoutPromise = new Promise<TData>((resolve) => {
        timer = setTimeout(() => {
            timedOut = true;
            resolve(fallback());
        }, COLD_NETWORK_TIMEOUT_MS);
    });

    try {
        const remotePromise = remote(ctx);
        const fresh = await Promise.race([remotePromise, timeoutPromise]);
        if (timedOut) {
            console.info('[cache] snapshot cold network timed out', queryKey);
            // LATE ADOPTION: a slow response that lost the race must still
            // land — push it into the snapshot + query cache when it arrives
            // so the page fills in instead of staying empty until a manual
            // refresh (device, 2026-06-10: a long playlist rendered "no
            // items" forever).
            trackLateFetch(
                queryKey,
                remotePromise
                    .then((late) => {
                        if (late === null || late === undefined) return;
                        writeSnapshot(queryKey, late);
                        queryClient.setQueryData(queryKey, late);
                        console.info('[cache] cold network late result adopted', queryKey);
                    })
                    .catch((err) => {
                        console.info('[cache] cold network late result failed', queryKey, {
                            error: (err as Error)?.message,
                        });
                    }),
            );
            return fresh;
        }
        writeSnapshot(queryKey, fresh);
        return fresh;
    } catch (err) {
        if (isLikelyNetworkError(err)) {
            console.info('[cache] cold network failed; returning null', queryKey, {
                error: (err as Error)?.message,
            });
            return fallback();
        }
        throw err;
    } finally {
        if (timer) clearTimeout(timer);
    }
};

/**
 * Stale-while-revalidate runner shared by `useCachedQuery` and every
 * cross-feature `queryOptions` factory. When the cache holds a value we return it IMMEDIATELY (so
 * Suspense ends, consumers see real data, and an offline session keeps
 * working) and fire the network call in the background as a fire-and-
 * forget revalidation. Failures (offline, 500, etc.) leave the cached
 * value in place. On a true cache miss we fall through to the network
 * exactly as before, and a failed network call propagates so the
 * surface's error boundary handles it.
 */
export const cachedSwr = async <TData>(args: {
    apply?: (db: LibraryCacheDb, fresh: TData) => Promise<void>;
    ctx: QueryFunctionContext;
    fromCache?: (db: LibraryCacheDb) => Promise<TData | undefined>;
    queryKey: QueryKey;
    remote: (ctx: QueryFunctionContext) => Promise<TData>;
}): Promise<TData> => {
    const { apply, ctx, queryKey, remote } = args;
    const fromCache = isMusicFolderScopedKey(queryKey) ? undefined : args.fromCache;
    // Perf: time the cache-vs-network breakdown per query. `path` distinguishes
    // a fast cache hit from a cold network read (and which fallback fired), so
    // a slow surface's logs show WHERE the time went. Pairs with the global
    // `[perf] query` total in react-query.ts.
    const __perfT0 = perfNow();
    const __perfKey = perfQueryKey(queryKey);
    const __perfLog = (path: string, extra?: Record<string, unknown>): void =>
        perfLog('cache', { key: __perfKey, ms: Math.round(perfNow() - __perfT0), path, ...extra });
    const serverId = currentServerOf(queryKey);
    const db = fromCache ? await waitForActiveDb(serverId) : activeDb(serverId);

    // Lock-starvation guard (perf fix #2). If a concurrent IndexedDB write
    // transaction (e.g. the sweep bulk-inserting rows) holds the DB lock,
    // `fromCache` can block for several seconds. We race it against a
    // wall-clock timeout so a render is never stuck on a slow Dexie call.
    //
    // BUT the old behaviour bailed to the NETWORK on every timeout — so during
    // a sweep, browsing a list the cache already had fell back to a server
    // round-trip and the user perceived the cache as "not working". For a
    // KNOWN-LOCAL key (a snapshot already exists, i.e. we've served it from
    // cache before) we instead AWAIT the cache read: it's strictly faster than
    // the network and avoids the spurious fallback. The short timeout +
    // network fallback is reserved for genuinely-cold keys, where waiting on a
    // possibly-empty Dexie read would needlessly delay first paint.
    const isLocallyAvailable = readSnapshot<TData>(queryKey) !== undefined;
    const FROM_CACHE_TIMEOUT_MS = 2_000;

    let cached: TData | undefined;
    // A cache read that missed the deadline below. It is still running, so its
    // rows are used when they arrive before the network, or instead of it.
    let lateCache: Promise<TData | undefined> | undefined;
    if (db && fromCache) {
        try {
            if (isLocallyAvailable) {
                // Await the cache read fully — it lost the lock race but the
                // data IS local, so serving it (slightly late) beats a network
                // round-trip and keeps the cache authoritative during a sweep.
                const result = await fromCache(db);
                if (result !== undefined) {
                    cached = result as TData;
                    writeSnapshot(queryKey, cached);
                }
                // result === undefined → the row vanished (e.g. delete); fall
                // through to the network silently.
            } else {
                // Cold key: bound the wait. Use a sentinel to distinguish a
                // genuine timeout (sentinel wins the race) from a legitimate
                // cache miss (fromCache returns undefined quickly).
                const TIMEOUT_SENTINEL = Symbol();
                const timeoutTicket = new Promise<typeof TIMEOUT_SENTINEL>((resolve) =>
                    setTimeout(() => resolve(TIMEOUT_SENTINEL), FROM_CACHE_TIMEOUT_MS),
                );
                const cacheRead = fromCache(db);
                const result = await Promise.race([cacheRead, timeoutTicket]);
                if (result === TIMEOUT_SENTINEL) {
                    lateCache = cacheRead.catch(() => undefined);
                    console.info(
                        '[cache] fromCache timed out (cold key) — falling back to network',
                        queryKey,
                    );
                    __perfLog('fromcache-timeout');
                } else if (result !== undefined) {
                    cached = result as TData;
                    writeSnapshot(queryKey, cached);
                }
                // result === undefined → genuine cache miss, fall through silently
            }
        } catch (err) {
            console.warn('[cache] fromCache failed', queryKey, err);
        }
    }

    if (cached !== undefined) {
        // Background revalidate — never awaited AND throttled per
        // queryKey. The user already has their data, so a slow or
        // failed network call must not block the render or throw out
        // of queryFn. The throttle prevents large-album / large-
        // playlist re-renders every time the user re-enters the page
        // within the TTL window.
        //
        // Sync-first: when the local cache is authoritative
        // (`shouldRevalidateFromNetwork()` returns false) the revalidate is
        // skipped entirely — the sweep owns freshness and an explicit
        // refresh re-opens the network window. Checked FIRST so a
        // suppressed revalidate doesn't consume the throttle slot.
        if (shouldRevalidateFromNetwork() && shouldRevalidate(queryKey)) {
            void (async () => {
                try {
                    const fresh = await remote(ctx);
                    // Defensive: skip setQueryData if the network came
                    // back with something less useful than what's
                    // cached. Without this guard, a barely-alive
                    // network that returns null / undefined / an empty
                    // list-response would overwrite the rendered
                    // cached data — the user observed albums showing
                    // their tracklist briefly then going blank a
                    // split-second later when a partial network
                    // response landed.
                    if (fresh === null || fresh === undefined) {
                        return;
                    }
                    if (db && apply) {
                        try {
                            await apply(db, fresh);
                        } catch (err) {
                            console.warn('[cache] apply failed (bg)', queryKey, err);
                        }
                    }
                    writeSnapshot(queryKey, fresh);
                    queryClient.setQueryData(queryKey, fresh);
                } catch (err) {
                    if ((err as Error)?.name !== 'AbortError') {
                        console.info('[cache] background revalidate failed', queryKey, err);
                    }
                }
            })();
        }
        return cached;
    }

    // Cold-path hard timeout. On Capacitor WebView offline, `fetch()`
    // can hang indefinitely instead of throwing. Force a return after
    // 8s so Suspense ends and the consumer can render the snapshot or
    // an empty state.
    const COLD_NETWORK_TIMEOUT_MS = 8_000;
    let timedOut = false;
    const timeoutPromise = new Promise<TData>((resolve) => {
        setTimeout(() => {
            timedOut = true;
            resolve(null as unknown as TData);
        }, COLD_NETWORK_TIMEOUT_MS);
    });

    // Helper for the offline / failure return path. If we already have
    // a snapshot for this queryKey (placeholderData rendered it on
    // mount), return that instead of `null` — otherwise the user sees
    // the data load, then erase a split-second later when the queryFn
    // resolves with null.
    const fallbackOnFailure = (): TData => {
        const snap = readSnapshot<TData>(queryKey);
        if (snap !== undefined) {
            console.info('[cache] cold network failed; falling back to snapshot', queryKey);
            return snap;
        }
        return null as unknown as TData;
    };

    const serveLateCache = (value: TData): TData => {
        writeSnapshot(queryKey, value);
        __perfLog('late-cache');
        return value;
    };

    // For every path without a network answer: wait for the late cache read, but
    // no longer than for the request, as a locked database must not keep the page
    // suspended. Rows that arrive after that still fill the page in.
    const awaitLateCache = async (): Promise<TData | undefined> => {
        const value = await Promise.race([lateCache, timeoutPromise]);
        if (value !== null && value !== undefined) return serveLateCache(value);
        if (lateCache) {
            trackLateFetch(
                queryKey,
                lateCache.then((late) => {
                    // A late network result that came first is newer.
                    if (late === null || late === undefined) return;
                    if (readSnapshot<TData>(queryKey) !== undefined) return;
                    queryClient.setQueryData(queryKey, serveLateCache(late));
                }),
            );
        }
        return undefined;
    };

    try {
        const remotePromise = remote(ctx);
        // LATE ADOPTION: the slow response still lands when it arrives -
        // persisted to Dexie + snapshot and pushed into the query cache
        // so the surface fills in instead of settling on empty forever.
        const adoptLateRemote = (): void =>
            trackLateFetch(
                queryKey,
                remotePromise
                    .then(async (late) => {
                        if (late === null || late === undefined) return;
                        if (db && apply) {
                            try {
                                await apply(db, late);
                            } catch (applyErr) {
                                console.warn('[cache] apply failed (late)', queryKey, applyErr);
                            }
                        }
                        writeSnapshot(queryKey, late);
                        queryClient.setQueryData(queryKey, late);
                        console.info('[cache] cold network late result adopted', queryKey);
                    })
                    .catch((err) => {
                        console.info('[cache] cold network late result failed', queryKey, {
                            error: (err as Error)?.message,
                        });
                    }),
            );
        let lateHit: TData | undefined;
        const lateHitPromise = new Promise<TData>((resolve) => {
            void lateCache?.then((value) => {
                if (value === null || value === undefined) return;
                lateHit = value;
                resolve(value);
            });
        });
        const fresh = await Promise.race([remotePromise, timeoutPromise, lateHitPromise]);
        if (lateHit !== undefined && fresh === lateHit) {
            if (shouldRevalidateFromNetwork()) adoptLateRemote();
            return serveLateCache(fresh);
        }
        if (timedOut) {
            console.info('[cache] cold network timed out', queryKey);
            __perfLog('cold-timeout');
            adoptLateRemote();
            return (await awaitLateCache()) ?? fallbackOnFailure();
        }
        if (fresh === null || fresh === undefined) {
            return (await awaitLateCache()) ?? fallbackOnFailure();
        }
        if (db && apply) {
            try {
                await apply(db, fresh);
            } catch (err) {
                console.warn('[cache] apply failed', queryKey, err);
            }
        }
        writeSnapshot(queryKey, fresh);
        __perfLog('cold-network');
        return fresh;
    } catch (err) {
        // Resilience: if we have a cached snapshot for this key, serve it on ANY
        // fetch error (network OR a transient server/controller throw) rather
        // than surfacing the error boundary — a previously-loaded album/playlist
        // stays visible through a flaky moment. Only when there's no cached
        // value do we distinguish: network errors degrade to an empty state,
        // genuine (non-network) errors rethrow so real bugs aren't swallowed.
        const snap = readSnapshot<TData>(queryKey);
        if (snap !== undefined) {
            console.info('[cache] cold fetch errored; serving cached snapshot', queryKey, {
                error: (err as Error)?.message,
            });
            __perfLog('cold-error-snapshot');
            return snap;
        }
        const late = await awaitLateCache();
        if (late !== undefined) return late;
        if (isLikelyNetworkError(err)) {
            console.info('[cache] cold network failed', queryKey, {
                error: (err as Error)?.message,
            });
            __perfLog('cold-network-fail');
            return null as unknown as TData;
        }
        throw err;
    }
};

// Bug 6 — helper to merge a single page into an existing InfiniteData
// snapshot. If the page param is already present (e.g. refetch of an
// already-loaded page), we replace the entry in place instead of appending,
// preventing duplicate pages from accumulating across refetches.
export const mergePage = <TPage, TPageParam>(
    existing: InfiniteData<TPage, TPageParam> | undefined,
    pageParam: TPageParam,
    page: TPage,
): InfiniteData<TPage, TPageParam> => {
    const pages = existing?.pages ? [...existing.pages] : [];
    const pageParams = existing?.pageParams ? [...existing.pageParams] : [];
    const idx = pageParams.findIndex((p) => p === pageParam);
    if (idx >= 0) {
        pages[idx] = page;
    } else {
        pages.push(page);
        pageParams.push(pageParam);
    }
    return { pageParams, pages };
};

// useCachedQuery -----------------------------------------------------------

export interface CachedQueryArgs<TData> {
    apply?: (db: LibraryCacheDb, fresh: TData) => Promise<void>;
    enabled?: boolean;
    fromCache?: (db: LibraryCacheDb) => Promise<TData | undefined>;
    queryKey: QueryKey;
    // The existing controller call — must return a promise of the same
    // shape react-query consumers expect today.
    remote: (ctx: QueryFunctionContext) => Promise<TData>;
    staleTime?: number;
}

export const useCachedQuery = <TData>(args: CachedQueryArgs<TData>) => {
    const { apply, enabled = true, fromCache, queryKey, remote, staleTime } = args;

    return useQuery<TData>({
        enabled,
        // react-query's NonFunctionGuard<T> constraint can't be satisfied
        // by a free generic TData. The cast is safe because our query
        // data shapes are always plain objects / arrays.
        placeholderData: (() => readSnapshot<TData>(queryKey)) as never,
        queryFn: (ctx) => cachedSwr<TData>({ apply, ctx, fromCache, queryKey, remote }),
        queryKey,
        staleTime,
    });
};
