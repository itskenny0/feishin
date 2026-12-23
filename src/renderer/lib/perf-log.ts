// Lightweight, taggable performance logging. Emits `[perf] <event>` console
// lines (captured by the debug-log receiver) so slow surfaces can be diagnosed
// from logs without attaching a profiler. Zero behaviour change — pure logging.
//
// Disable at runtime with `localStorage.setItem('perfLog', 'off')`; re-enable by
// removing the key (or setting anything other than 'off'). The enabled flag is
// read once and cached so the hot paths (the global query observer, image
// resolves) pay only a boolean check.

import { useEffect, useRef } from 'react';

let cachedEnabled: boolean | undefined;

const isEnabled = (): boolean => {
    if (cachedEnabled === undefined) {
        try {
            cachedEnabled = localStorage.getItem('perfLog') !== 'off';
        } catch {
            cachedEnabled = true;
        }
    }
    return cachedEnabled;
};

export const perfNow = (): number => {
    try {
        return performance.now();
    } catch {
        return 0;
    }
};

export const perfLog = (event: string, data?: Record<string, unknown>): void => {
    if (!isEnabled()) return;
    try {
        if (data) {
            console.info(`[perf] ${event}`, data);
        } else {
            console.info(`[perf] ${event}`);
        }
    } catch {
        /* logging must never throw */
    }
};

// Compact a react-query key into a readable `[perf]` label: the string segments
// plus a couple of identifying scalar fields from any filter object (so e.g.
// `[server, 'albumArtist', 'topSongs', {id, type}]` becomes
// `albumArtist/topSongs/id=…/type=personal`).
export const perfQueryKey = (key: unknown): string => {
    if (!Array.isArray(key)) return String(key);
    const parts: string[] = [];
    for (const p of key) {
        if (typeof p === 'string') {
            parts.push(p);
        } else if (p && typeof p === 'object') {
            for (const k of ['id', 'type', 'sortBy', 'searchTerm', 'artistIds']) {
                const v = (p as Record<string, unknown>)[k];
                if (typeof v === 'string' || typeof v === 'number') parts.push(`${k}=${v}`);
            }
        }
        if (parts.length >= 6) break;
    }
    return parts.join('/');
};

// Navigation timing: ResponsiveLayout marks each route change while rendering;
// route components log their settle time relative to the most recent nav.
let lastNavAt = perfNow();
let lastNavPath = '';
let lastNavId: string | undefined;

// `navigationId` is the one search navigations carry in their location state: a
// new id opens the page again on the same path.
export const perfMarkNav = (path: string, navigationId?: string): void => {
    if (path === lastNavPath && navigationId === lastNavId) return;
    lastNavAt = perfNow();
    lastNavPath = path;
    lastNavId = navigationId;
    perfLog('nav', { path });
};

// Log when a route's content first commits, measured from the last nav. `ready`
// lets a route defer the mark until its data has actually resolved (e.g. past a
// Suspense boundary) rather than firing for a skeleton.
export const usePerfRouteMount = (name: string, ready = true): void => {
    const logged = useRef(false);
    useEffect(() => {
        if (logged.current || !ready) return;
        logged.current = true;
        perfLog('route', { ms: Math.round(perfNow() - lastNavAt), name, path: lastNavPath });
    }, [name, ready]);
};
