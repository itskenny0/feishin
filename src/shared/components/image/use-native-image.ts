import { useEffect, useMemo, useRef, useState } from 'react';

import { ImageRequest } from '/@/shared/types/domain-types';

// Whether the most recent serve for (item, variant) was DEGRADED (stale row
// or under-sized substitute). Queried at adoption time to decide whether to
// arm the upgrade re-resolve.
type ThumbnailDegradedProbe = (itemId: string, variant: string) => boolean;

// The renderer registers a thumbnail resolver at startup. Shared code
// (this hook) lives in a bundle that doesn't have direct access to
// renderer-only modules, so we expose a tiny registration point and call
// through it. When the resolver isn't registered (test contexts, the
// shared bundle being imported elsewhere), the hook falls back to a plain
// network fetch.
type ThumbnailResolver = (
    itemId: string,
    variant: string,
    request: ImageRequest | string,
) => Promise<string>;
// Refcounted shared-URL pair. When registered, the hook prefers these over
// the per-call `resolveThumbnailRef` so concurrent mounts of the same item
// share ONE object URL (revoked only when the last consumer releases it),
// instead of each mount minting + revoking its own blob: URL during scroll.
type ThumbnailUrlAcquirer = (
    itemId: string,
    variant: string,
    request: ImageRequest | string,
) => Promise<string>;
// Non-acquiring synchronous probe for the initial render-time paint. Returns
// the URL (and the variant it would be served under — exact or a cross-variant
// sibling) WITHOUT taking a reference, so a cached cover can paint on the VERY
// FIRST render, before the resolve effect runs and acquires the real ref.
type ThumbnailUrlInitProbe = (
    itemId: string,
    variant: string,
) => undefined | { url: string; variant: string };
// Synchronous peek: returns a live shared blob: URL (taking a reference the
// caller must release) when the cover is already held in memory, undefined
// otherwise. Lets an already-cached cover paint with NO loading state.
// Cross-variant: when the exact variant isn't held but a sibling is (e.g. the
// never-swept fullScreen cover, served from the album's in-memory itemCard),
// it returns the sibling's URL and the variant it was actually taken under —
// the caller MUST release by that returned variant, not the requested one.
type ThumbnailUrlPeeker = (
    itemId: string,
    variant: string,
    request: ImageRequest | string,
) => undefined | { url: string; variant: string };
// Non-acquiring membership probe: true when a live shared URL exists for the
// (item, variant). Takes NO reference — purely a hint for consumers (e.g.
// `<BaseImage>` skipping its load debounce / viewport wait when the cover
// would paint synchronously anyway).
type ThumbnailUrlProber = (itemId: string, variant: string) => boolean;

// The releaser MUST be keyed by the SAME (itemId, variant) the URL was
// acquired with — two surfaces of one item at different variants each own
// their own shared URL + refcount. Releasing by bare itemId would
// decrement (and prematurely revoke) the wrong variant's entry. The
// optional `url` is the blob: URL the consumer actually held, so a release
// that races an upgrade (which displaces the keyed entry) settles against
// the right blob instead of corrupting the fresh entry's refcount.
type ThumbnailUrlReleaser = (itemId: string, variant: string, url?: string) => void;

/**
 * Fired by the cache layer (with `detail: { itemId, variant }`) when the
 * exact bucket for a previously-degraded serve lands in Dexie. Consumers
 * holding a degraded adoption re-resolve to pick up the fresh blob. Without a
 * detail (the cache DB just opened) it addresses every one of them.
 */
export const THUMBNAIL_UPGRADED_EVENT = 'feishin:thumbnail-upgraded';

// Surface bucket used when a request doesn't declare one (legacy callers,
// the `imageUrl` branch, or anything that hasn't threaded a `type` through).
// Matches the resolver's own DEFAULT_VARIANT — the full-resolution cover.
const DEFAULT_VARIANT = 'fullScreen';

/**
 * Sentinel "URL" the thumbnail resolver returns when the server has
 * AUTHORITATIVELY said this item has no artwork (a 404, possibly served
 * from the negative cache). Consumers jump straight to their error /
 * placeholder state instead of fetching the raw URL — that fetch 404s
 * again online and hangs for the full timeout against an unreachable
 * server. Never a routable URL.
 */
export const NO_ARTWORK_URL = 'feishin://no-artwork';

/**
 * Sentinel: the cover isn't in the local cache YET (sync-only app, sweep hasn't
 * reached it). Distinct from NO_ARTWORK_URL (which is terminal/error): a pending
 * cover stays in a recoverable loading state and must NOT fall through to a
 * network fetch of the raw URL — that's the "covers feel remote-downloaded even
 * when cached" bug. It repaints when the sweep writes the row (the resolver
 * records a degraded serve, so finishUpgrade fires THUMBNAIL_UPGRADED_EVENT and
 * the degraded-adoption effect below re-resolves to the blob). Never routable.
 */
export const PENDING_SYNC_URL = 'feishin://pending-sync';

// Cover-resolution perf logging. The shared bundle can't import the renderer's
// perf-log module, so this emits `[perf] cover` console lines (captured by the
// debug-log receiver) directly. Only the ASYNC outcomes are logged (the
// synchronous peek fast-path isn't), so it never floods. Honors the same
// `localStorage.perfLog='off'` switch as the renderer perf-log.
let coverPerfEnabled: boolean | undefined;
const logCoverResolve = (data: Record<string, unknown>): void => {
    if (coverPerfEnabled === undefined) {
        try {
            coverPerfEnabled = localStorage.getItem('perfLog') !== 'off';
        } catch {
            coverPerfEnabled = true;
        }
    }
    if (!coverPerfEnabled) return;
    try {
        console.info('[perf] cover', data);
    } catch {
        /* logging must never throw */
    }
};

let resolveThumbnailRef: null | ThumbnailResolver = null;
let acquireThumbnailUrlRef: null | ThumbnailUrlAcquirer = null;
let releaseThumbnailUrlRef: null | ThumbnailUrlReleaser = null;
let peekThumbnailUrlRef: null | ThumbnailUrlPeeker = null;
let probeThumbnailUrlRef: null | ThumbnailUrlProber = null;
let initProbeThumbnailUrlRef: null | ThumbnailUrlInitProbe = null;
let probeDegradedRef: null | ThumbnailDegradedProbe = null;

export const registerThumbnailResolver = (fn: null | ThumbnailResolver): void => {
    resolveThumbnailRef = fn;
};

export const registerThumbnailDegradedProbe = (fn: null | ThumbnailDegradedProbe): void => {
    probeDegradedRef = fn;
};

export const registerThumbnailUrlCache = (
    acquire: null | ThumbnailUrlAcquirer,
    release: null | ThumbnailUrlReleaser,
    peek: null | ThumbnailUrlPeeker = null,
    probe: null | ThumbnailUrlProber = null,
    initProbe: null | ThumbnailUrlInitProbe = null,
): void => {
    acquireThumbnailUrlRef = acquire;
    releaseThumbnailUrlRef = release;
    peekThumbnailUrlRef = peek;
    probeThumbnailUrlRef = probe;
    initProbeThumbnailUrlRef = initProbe;
};

/**
 * True when a live shared blob: URL is already held in memory for this
 * (item, variant) — i.e. `useNativeImage` would paint it synchronously via
 * the peek fast path with no async hop. Never takes a reference. Consumers
 * use it to skip first-load niceties (debounce, viewport gating) that only
 * make sense when the image would otherwise hit Dexie or the network.
 */
export const hasSharedThumbnailUrl = (itemId: string, variant?: string): boolean =>
    probeThumbnailUrlRef?.(itemId, variant ?? DEFAULT_VARIANT) ?? false;

// Resolve via the shared refcounted cache when available. Returns the
// shared (already-refcounted) URL on a hit, or undefined on a miss so the
// caller falls through to a direct fetch. The caller owns releasing the
// returned URL's refcount via `releaseSharedThumbnailUrl`.
const tryAcquireSharedThumbnail = async (
    itemId: string,
    variant: string,
    request: ImageRequest,
): Promise<string | undefined> => {
    if (!acquireThumbnailUrlRef) return undefined;
    try {
        const resolved = await acquireThumbnailUrlRef(itemId, variant, request);
        return resolved === request.url ? undefined : resolved;
    } catch {
        return undefined;
    }
};

const releaseSharedThumbnailUrl = (itemId: string, variant: string, url?: string): void => {
    releaseThumbnailUrlRef?.(itemId, variant, url);
};

const tryResolveThumbnail = async (
    itemId: string,
    variant: string,
    request: ImageRequest,
): Promise<string | undefined> => {
    if (!resolveThumbnailRef) return undefined;
    try {
        const resolved = await resolveThumbnailRef(itemId, variant, request);
        return resolved === request.url ? undefined : resolved;
    } catch {
        return undefined;
    }
};

type FetchPriority = 'auto' | 'high' | 'low';

interface NativeImageState {
    displaySrc?: string;
    // 'notcached' (sync-only): the cover is not in the local cache and we will
    // NOT download it on demand — the component shows a "not cached" placeholder
    // (distinct from 'loading'). It repaints to 'loaded' when the sweep writes
    // the row (THUMBNAIL_UPGRADED_EVENT).
    status: 'error' | 'idle' | 'loaded' | 'loading' | 'notcached';
}

interface UseNativeImageArgs {
    enabled: boolean;
    fetchPriority?: FetchPriority;
    onFetchError?: () => void;
    request?: ImageRequest | null;
}

export function useNativeImage({
    enabled,
    fetchPriority,
    onFetchError,
    request,
}: UseNativeImageArgs) {
    const abortControllerRef = useRef<AbortController | null>(null);
    const loadedRequestSignatureRef = useRef<null | string>(null);
    const objectUrlRef = useRef<null | string>(null);
    // When the current objectUrl came from the shared refcounted cache we
    // release it (decrement refcount) rather than revoking it directly —
    // another mounted consumer of the same (item, variant) may still be
    // displaying the same blob: URL. Holds the (itemId, variant) whose
    // refcount we own, or null when objectUrlRef is a self-minted
    // (fetch->blob) URL we must revoke. The variant MUST match what we
    // acquired with so we release the correct shared entry.
    const sharedUrlRef = useRef<null | { itemId: string; variant: string }>(null);
    const onFetchErrorRef = useRef(onFetchError);
    const [state, setState] = useState<NativeImageState>(() => {
        // Synchronous initial paint. If a cover (the exact variant OR a
        // cross-variant sibling — e.g. the never-swept fullScreen cover served
        // from the album's in-memory itemCard) is already held in memory, seed
        // `displaySrc` on the VERY FIRST render so the <img> mounts with the
        // cover already set: no skeleton frame, and (under the fullscreen
        // player's `AnimatePresence initial={false}`) no fade-in either. The
        // resolve effect below acquires the real refcount; this seed takes
        // none (a shared entry can't be revoked within a single frame).
        if (enabled && request?.cacheItemId && initProbeThumbnailUrlRef) {
            const probed = initProbeThumbnailUrlRef(
                request.cacheItemId,
                request.variant ?? DEFAULT_VARIANT,
            );
            if (probed) return { displaySrc: probed.url, status: 'loaded' };
        }
        return { status: 'idle' };
    });
    // Armed when the CURRENT adoption was served degraded (stale row /
    // under-sized substitute) — a matching `feishin:thumbnail-upgraded`
    // event then forces a re-resolve to pick up the fresh blob.
    const degradedRef = useRef<null | { itemId: string; variant: string }>(null);
    // Set by the upgrade handler so the re-resolve keeps painting the old
    // (still-valid, grace-protected) URL instead of flashing a skeleton.
    const keepSrcOnNextResolveRef = useRef(false);
    const [upgradeNonce, setUpgradeNonce] = useState(0);

    // STABLE signature of the request. Deliberately omits volatile /
    // identity-only fields: when `home` renders from a snapshot and then
    // react-query swaps in a fresh data array, the `request` OBJECT is a
    // new identity but the URL / cache key / variant are unchanged. Keying
    // the resolve effect off this string (instead of the object) means an
    // identity-only change does NOT tear down an already-correct image and
    // re-resolve it from skeleton ("instant then slow redraw").
    const requestSignature = useMemo(() => {
        if (!request) {
            return null;
        }

        return JSON.stringify({
            cacheItemId: request.cacheItemId,
            cacheKey: request.cacheKey,
            cacheSize: request.cacheSize,
            credentials: request.credentials,
            headers: request.headers,
            url: request.url,
            variant: request.variant,
        });
    }, [request]);

    // Latest `request` object, read inside the resolve effect WITHOUT making
    // the effect depend on its identity. The effect is gated on
    // `requestSignature` (stable) instead, so a new object carrying the same
    // signature reuses the in-flight / loaded image rather than restarting.
    const requestRef = useRef(request);
    requestRef.current = request;

    onFetchErrorRef.current = onFetchError;

    useEffect(() => {
        // Read the latest request via the ref so this effect's behaviour is
        // gated purely on the STABLE `requestSignature` (dep array below),
        // not on the request object's identity.
        const request = requestRef.current;

        const abortCurrentRequest = () => {
            abortControllerRef.current?.abort();
            abortControllerRef.current = null;
        };

        const revokeObjectUrl = () => {
            if (!objectUrlRef.current) {
                return;
            }

            if (sharedUrlRef.current) {
                // Shared refcounted URL: release our reference instead of
                // revoking — the cache revokes once the last consumer lets
                // go. Release by the SAME (item, variant) we acquired with,
                // carrying the held URL so a release racing an upgrade
                // settles against the displaced entry, not the fresh one.
                releaseSharedThumbnailUrl(
                    sharedUrlRef.current.itemId,
                    sharedUrlRef.current.variant,
                    objectUrlRef.current,
                );
                sharedUrlRef.current = null;
            } else {
                URL.revokeObjectURL(objectUrlRef.current);
            }
            objectUrlRef.current = null;
            loadedRequestSignatureRef.current = null;
        };

        if (!request || !requestSignature) {
            abortCurrentRequest();
            revokeObjectUrl();
            setState({ status: 'idle' });
            return;
        }

        if (!enabled) {
            abortCurrentRequest();
            setState((currentState) =>
                currentState.displaySrc
                    ? { ...currentState, status: 'loaded' }
                    : { status: 'idle' },
            );
            return;
        }

        if (loadedRequestSignatureRef.current === requestSignature && objectUrlRef.current) {
            setState({ displaySrc: objectUrlRef.current, status: 'loaded' });
            return;
        }

        abortCurrentRequest();
        revokeObjectUrl();

        // Synchronous fast path: a cover already held in the shared memory
        // cache (the exact variant OR a cross-variant sibling, including the
        // zero-ref grace window) paints immediately — no skeleton state, no
        // async hop, no Dexie roundtrip. The peek takes a reference that
        // revokeObjectUrl/unmount releases. SKIPPED on an upgrade re-resolve
        // (`keepSrcOnNextResolveRef`): there we WANT the async path so the
        // freshly-written exact bucket replaces the sibling — a sync peek
        // would just re-serve the same sibling and never upgrade.
        if (!keepSrcOnNextResolveRef.current && request.cacheItemId && peekThumbnailUrlRef) {
            const cacheVariant = request.variant ?? DEFAULT_VARIANT;
            const peeked = peekThumbnailUrlRef(request.cacheItemId, cacheVariant, request);
            if (peeked) {
                objectUrlRef.current = peeked.url;
                // Release by the variant the URL was ACTUALLY taken under — a
                // cross-variant sibling differs from the requested variant, and
                // releasing by the request would decrement the wrong entry.
                sharedUrlRef.current = {
                    itemId: request.cacheItemId,
                    variant: peeked.variant,
                };
                loadedRequestSignatureRef.current = requestSignature;
                setState({ displaySrc: peeked.url, status: 'loaded' });
                // A cross-variant serve is degraded (the peek already recorded
                // it + scheduled the exact-bucket generate); arm the upgrade on
                // the REQUESTED variant so finishUpgrade()'s event swaps in the
                // real size. An exact serve consults the degraded probe.
                const crossVariant = peeked.variant !== cacheVariant;
                degradedRef.current =
                    crossVariant || probeDegradedRef?.(request.cacheItemId, cacheVariant)
                        ? { itemId: request.cacheItemId, variant: cacheVariant }
                        : null;
                return;
            }
        }

        // An upgrade re-resolve keeps painting the old (grace-protected) URL
        // while the fresh blob resolves — dropping to a skeleton for a
        // background quality bump would look like a redraw.
        const keepSrc = keepSrcOnNextResolveRef.current;
        keepSrcOnNextResolveRef.current = false;
        setState((currentState) =>
            keepSrc && currentState.displaySrc
                ? { displaySrc: currentState.displaySrc, status: 'loading' }
                : { status: 'loading' },
        );

        const abortController = new AbortController();
        abortControllerRef.current = abortController;

        void (async () => {
            const coverT0 = performance.now();
            try {
                // Dexie thumbnail cache first when the request carries an
                // explicit `cacheItemId`. resolveThumbnail returns a blob:
                // URL backed by the persistent table; on a cache miss it
                // fetches, writes Dexie, and returns the blob URL anyway,
                // so the subsequent network branch is a fall-back for
                // bundles where the cache module isn't available.
                // (`cacheSize` doesn't gate this: 0 means "original size".)
                if (request.cacheItemId) {
                    // Prefer the shared refcounted cache so concurrent
                    // mounts of the same item reuse ONE object URL. Falls
                    // back to the per-call resolver when the shared cache
                    // isn't registered (e.g. the shared bundle imported
                    // outside the renderer).
                    const useShared = Boolean(acquireThumbnailUrlRef);
                    const cacheItemId = request.cacheItemId;
                    // The surface bucket selects which pre-sized cover the
                    // resolver serves (schema v11 keys `[itemId, variant]`).
                    // `ItemImage` threads its `type` through as `variant`;
                    // anything without one collapses to the full-res cover.
                    const cacheVariant = request.variant ?? DEFAULT_VARIANT;
                    // Race the cache lookup against a 5s cap. The lookup
                    // may await a shared in-flight promise from the thumbnail
                    // sweep (which has its own 20s network timeout); without
                    // the race the image component spins for up to 20s before
                    // the sweep task resolves and we can fall through to a
                    // direct fetch.
                    let timedOut = false;
                    const cacheTimeout = new Promise<undefined>((resolve) => {
                        setTimeout(() => {
                            timedOut = true;
                            resolve(undefined);
                        }, 5_000);
                    });
                    // Keep the acquire promise around so that if the 5s cap
                    // wins the race we can still release the (shared) ref it
                    // eventually acquires — otherwise the refcount leaks and
                    // the blob: URL is never revoked.
                    const lookupPromise = useShared
                        ? tryAcquireSharedThumbnail(cacheItemId, cacheVariant, request)
                        : tryResolveThumbnail(cacheItemId, cacheVariant, request);
                    if (useShared) {
                        void lookupPromise.then((late) => {
                            // Any real cover qualifies: file-backed covers
                            // resolve to native file URLs, not blob: URLs.
                            if (
                                !timedOut ||
                                !late ||
                                late === NO_ARTWORK_URL ||
                                late === PENDING_SYNC_URL
                            ) {
                                return;
                            }
                            if (objectUrlRef.current === late) return;
                            // The resolver result arrived AFTER the 5s cap.
                            // If nothing else has painted yet (the raw-URL
                            // fallback fetch can hang for minutes against a
                            // slow server) ADOPT it — releasing it left the
                            // surface on the placeholder forever (device,
                            // 2026-06-10: fullscreen player art).
                            if (!abortController.signal.aborted && objectUrlRef.current === null) {
                                objectUrlRef.current = late;
                                sharedUrlRef.current = {
                                    itemId: cacheItemId,
                                    variant: cacheVariant,
                                };
                                loadedRequestSignatureRef.current = requestSignature;
                                degradedRef.current = probeDegradedRef?.(cacheItemId, cacheVariant)
                                    ? { itemId: cacheItemId, variant: cacheVariant }
                                    : null;
                                logCoverResolve({
                                    id: cacheItemId,
                                    kind: 'late-adopt',
                                    ms: Math.round(performance.now() - coverT0),
                                    variant: cacheVariant,
                                });
                                setState({ displaySrc: late, status: 'loaded' });
                                return;
                            }
                            releaseSharedThumbnailUrl(cacheItemId, cacheVariant, late);
                        });
                    }
                    const cached = await Promise.race([lookupPromise, cacheTimeout]);
                    if (abortController.signal.aborted) {
                        // The resolver hands back a blob: URL even on a
                        // cache hit. If the consumer unmounted while the
                        // resolver was in flight, release/revoke it before
                        // bailing so we don't leak the object URL.
                        if (cached && cached.startsWith('blob:')) {
                            if (useShared) {
                                releaseSharedThumbnailUrl(cacheItemId, cacheVariant, cached);
                            } else {
                                URL.revokeObjectURL(cached);
                            }
                        }
                        return;
                    }
                    if (cached === NO_ARTWORK_URL) {
                        // Authoritative "this item has no artwork" (negative
                        // cache / fresh 404). Surface the unloader NOW —
                        // fetching the raw URL would 404 again online and
                        // hang for the full timeout against an unreachable
                        // server, pinning the cell in a skeleton.
                        loadedRequestSignatureRef.current = requestSignature;
                        degradedRef.current = null;
                        setState({ status: 'error' });
                        onFetchErrorRef.current?.();
                        return;
                    }
                    if (cached === PENDING_SYNC_URL) {
                        // Not in the local cache yet (sync-only). Show the
                        // "not cached" placeholder (NOT a forever-spinning
                        // loader) and DON'T fetch the raw URL — the resolver
                        // recorded a degraded serve, so when the sweep writes
                        // this row finishUpgrade fires THUMBNAIL_UPGRADED_EVENT
                        // and the effect below re-resolves to the cached image.
                        // Keep any already-painted src.
                        loadedRequestSignatureRef.current = requestSignature;
                        degradedRef.current = { itemId: cacheItemId, variant: cacheVariant };
                        if (!objectUrlRef.current) {
                            setState({ status: 'notcached' });
                        }
                        logCoverResolve({
                            id: cacheItemId,
                            kind: 'pending',
                            ms: Math.round(performance.now() - coverT0),
                            variant: cacheVariant,
                        });
                        return;
                    }
                    if (cached) {
                        objectUrlRef.current = cached;
                        sharedUrlRef.current = useShared
                            ? { itemId: cacheItemId, variant: cacheVariant }
                            : null;
                        loadedRequestSignatureRef.current = requestSignature;
                        setState({ displaySrc: cached, status: 'loaded' });
                        // A degraded serve (stale row / under-sized
                        // substitute) re-resolves when the exact bucket
                        // lands — see the upgrade-event effect below.
                        degradedRef.current = probeDegradedRef?.(cacheItemId, cacheVariant)
                            ? { itemId: cacheItemId, variant: cacheVariant }
                            : null;
                        {
                            const ms = Math.round(performance.now() - coverT0);
                            const kind = cached.startsWith('blob:') ? 'blob' : 'file';
                            // Log slow resolves + any blob (a blob means this
                            // cover ISN'T on the fast file-URL path).
                            if (ms > 120 || kind === 'blob') {
                                logCoverResolve({
                                    id: cacheItemId,
                                    kind,
                                    ms,
                                    variant: cacheVariant,
                                });
                            }
                        }
                        return;
                    }
                    // Cache lookup lost the 5s race (timedOut) but the
                    // resolver may still be in flight (e.g. awaiting a shared
                    // sweep task). Do NOT drop an already-correct displayed
                    // image back to skeleton: if we already have a loaded
                    // object URL keep showing it and let the late `.then`
                    // above reconcile. Only fall through to a direct network
                    // fetch when nothing is currently displayed.
                    if (timedOut && objectUrlRef.current) {
                        logCoverResolve({
                            id: cacheItemId,
                            kind: 'cap-keep-old',
                            ms: Math.round(performance.now() - coverT0),
                            variant: cacheVariant,
                        });
                        setState({ displaySrc: objectUrlRef.current, status: 'loaded' });
                        return;
                    }
                    // Sync-only: a cache request that resolved to nothing usable
                    // (miss / 5s-cap timeout) is NOT in the local cache. Never
                    // fall through to a raw-URL download — show the "not cached"
                    // placeholder. The degraded-ref arms the upgrade so it
                    // repaints the instant the sweep writes this row
                    // (THUMBNAIL_UPGRADED_EVENT); the late-adopt above still
                    // swaps in a blob that lands after the cap.
                    loadedRequestSignatureRef.current = requestSignature;
                    degradedRef.current = { itemId: cacheItemId, variant: cacheVariant };
                    if (!objectUrlRef.current) {
                        setState({ status: 'notcached' });
                    }
                    logCoverResolve({
                        id: cacheItemId,
                        kind: 'notcached',
                        ms: Math.round(performance.now() - coverT0),
                        variant: cacheVariant,
                    });
                    return;
                }

                const init = {
                    credentials: request.credentials,
                    headers: request.headers,
                    signal: abortController.signal,
                } as RequestInit & { priority?: FetchPriority };

                if (fetchPriority) {
                    init.priority = fetchPriority;
                }

                const response = await fetch(request.url, init);

                if (!response.ok) {
                    throw new Error(`Failed to load image: ${response.status}`);
                }

                const blob = await response.blob();

                if (abortController.signal.aborted) {
                    return;
                }

                // A late resolver adoption may have painted while this
                // fetch was in flight — keep it (clobbering would leak its
                // shared refcount and re-decode the same cover).
                if (objectUrlRef.current) {
                    return;
                }
                const objectUrl = URL.createObjectURL(blob);
                objectUrlRef.current = objectUrl;
                sharedUrlRef.current = null;
                loadedRequestSignatureRef.current = requestSignature;
                // A direct fetch of the raw URL is full quality — never
                // degraded.
                degradedRef.current = null;
                logCoverResolve({
                    id: request.cacheItemId,
                    kind: 'network-fetch',
                    ms: Math.round(performance.now() - coverT0),
                    variant: request.variant ?? DEFAULT_VARIANT,
                });
                setState({ displaySrc: objectUrl, status: 'loaded' });
            } catch {
                if (abortController.signal.aborted) {
                    return;
                }

                revokeObjectUrl();
                setState({ status: 'error' });
                onFetchErrorRef.current?.();
            } finally {
                if (abortControllerRef.current === abortController) {
                    abortControllerRef.current = null;
                }
            }
        })();

        return () => {
            abortController.abort();

            if (abortControllerRef.current === abortController) {
                abortControllerRef.current = null;
            }
        };
        // Gated on the STABLE `requestSignature`, NOT on the `request`
        // object identity. A new request object carrying the same signature
        // (the home snapshot → react-query swap) is a no-op for this effect,
        // so an already-loaded image is never torn down and re-resolved.
        // `upgradeNonce` forces a re-resolve after a degraded adoption's
        // exact bucket lands (the signature alone would short-circuit it).
    }, [enabled, fetchPriority, requestSignature, upgradeNonce]);

    // Degraded-adoption upgrades: when the cache layer announces that the
    // exact bucket for the (item, variant) we adopted DEGRADED has been
    // written, force the resolve effect to run again — it releases the old
    // reference and adopts the fresh blob (keeping the old src painted in
    // the meantime, so the bump never flashes a skeleton).
    useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const onUpgraded = (event: Event): void => {
            const detail = (
                event as CustomEvent<
                    undefined | { itemId: string; replaced?: boolean; variant: string }
                >
            ).detail;
            // A replaced cover keeps its id, so every holder re-resolves, not
            // only the ones that were served a substitute.
            const held = requestRef.current;
            const armed =
                detail?.replaced && held?.cacheItemId
                    ? { itemId: held.cacheItemId, variant: held.variant ?? DEFAULT_VARIANT }
                    : degradedRef.current;
            if (!armed) return;
            if (detail && (detail.itemId !== armed.itemId || detail.variant !== armed.variant)) {
                return;
            }
            degradedRef.current = null;
            loadedRequestSignatureRef.current = null;
            keepSrcOnNextResolveRef.current = true;
            setUpgradeNonce((nonce) => nonce + 1);
        };
        window.addEventListener(THUMBNAIL_UPGRADED_EVENT, onUpgraded);
        return () => window.removeEventListener(THUMBNAIL_UPGRADED_EVENT, onUpgraded);
    }, []);

    useEffect(() => {
        return () => {
            abortControllerRef.current?.abort();

            if (objectUrlRef.current) {
                if (sharedUrlRef.current) {
                    releaseSharedThumbnailUrl(
                        sharedUrlRef.current.itemId,
                        sharedUrlRef.current.variant,
                        objectUrlRef.current,
                    );
                    sharedUrlRef.current = null;
                } else {
                    URL.revokeObjectURL(objectUrlRef.current);
                }
                objectUrlRef.current = null;
            }
        };
    }, []);

    return {
        displaySrc: state.displaySrc,
        isError: state.status === 'error',
        isLoaded: state.status === 'loaded',
        isLoading: state.status === 'loading',
        isNotCached: state.status === 'notcached',
    };
}
