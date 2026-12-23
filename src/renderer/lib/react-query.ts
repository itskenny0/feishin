import type {
    DefaultOptions,
    QueryOptions,
    UseInfiniteQueryOptions,
    UseMutationOptions,
    UseQueryOptions,
} from '@tanstack/react-query';

import { onlineManager, QueryCache, QueryClient } from '@tanstack/react-query';
import i18n from 'i18next';

import { queryKeys } from '/@/renderer/api/query-keys';
import { getNavigatorOnline } from '/@/renderer/lib/network-status';
import { perfLog, perfNow, perfQueryKey } from '/@/renderer/lib/perf-log';
import { toast } from '/@/shared/components/toast/toast';

type ErrorCategory = 'auth' | 'network' | 'server' | 'unknown';

// Raw "Failed to <whatever>" controller strings are noisy and unhelpful for
// users. We classify by message contents and surface a single user-friendly
// line per category. Defaults are inlined so we never show an untranslated
// key if the locale file is older than this code.
const classifyError = (error: Error): { category: ErrorCategory; userMessage: string } => {
    const msg = error.message ?? '';
    const lowered = msg.toLowerCase();
    // The API clients translate the message of a transport error but keep its code
    const code = (error as { code?: string }).code;

    if (
        code === 'ERR_NETWORK' ||
        code === 'ECONNABORTED' ||
        code === 'ETIMEDOUT' ||
        lowered.includes('failed to fetch') ||
        lowered.includes('load failed') ||
        lowered.includes('network') ||
        lowered.includes('econnrefused') ||
        lowered.includes('etimedout') ||
        lowered.includes('fetch')
    ) {
        return {
            category: 'network',
            userMessage: i18n.t('error.networkErrorFriendly', {
                defaultValue: 'Could not reach the server. Check your network and try again.',
            }),
        };
    }

    if (
        lowered.includes('unauthorized') ||
        lowered.includes('forbidden') ||
        lowered.includes('401') ||
        lowered.includes('403')
    ) {
        return {
            category: 'auth',
            userMessage: i18n.t('error.authError', {
                defaultValue: 'Your session may have expired. Try signing in again.',
            }),
        };
    }

    if (
        lowered.includes('500') ||
        lowered.includes('502') ||
        lowered.includes('503') ||
        lowered.includes('failed to')
    ) {
        return {
            category: 'server',
            userMessage: i18n.t('error.serverError', {
                defaultValue: 'The server had trouble with that request. Try again in a moment.',
            }),
        };
    }

    return {
        category: 'unknown',
        userMessage: msg || i18n.t('error.unknownError', { defaultValue: 'Something went wrong.' }),
    };
};

const queryCache = new QueryCache({
    onError: (error: any, query) => {
        if (query.state.data !== undefined) {
            // Keep the raw error in devtools so debugging isn't hindered by
            // the friendlier surface copy.
            console.error(error);
            const { userMessage } = classifyError(error as Error);
            toast.show({ message: userMessage, type: 'error' });
        }
    },
});

const MAX_QUERY_RETRIES = 3;
const MAX_MUTATION_RETRIES = 3;

// Retrying an auth (401/403) or not-found (404) error is pointless — the
// response won't change on a re-request and it just delays the friendly toast
// / re-auth flow. Mirrors the error classification in `cache/mutations.ts`
// (`isRetryable`) so the two retry systems agree on what's worth retrying.
const isAuthOrNotFound = (error: any): boolean => {
    const status = error?.response?.status;
    if (status === 401 || status === 403 || status === 404) {
        return true;
    }
    const lowered = (error?.message ?? '').toString().toLowerCase();
    return lowered.includes('unauthorized') || lowered.includes('forbidden');
};

// Jittered exponential backoff (1s, 2s, 4s … capped at 30s, ±25%), matching
// the durable mutation worker's `jitteredBackoffMs` so behaviour is consistent
// across both retry systems and concurrent failures don't synchronise.
let retryLogCounter = 0;
const jitteredRetryDelay = (attempt: number): number => {
    const delay = Math.round(Math.min(30_000, 1_000 * 2 ** attempt) * (0.75 + Math.random() * 0.5));
    // Sampled so a network outage doesn't flood the console.
    if (retryLogCounter++ % 8 === 0) {
        console.info(`[net] retry attempt ${attempt + 1} after ${delay}ms`);
    }
    return delay;
};

const retryQuery = (failureCount: number, error: unknown): boolean => {
    if (process.env.NODE_ENV !== 'production') {
        return false;
    }
    if (isAuthOrNotFound(error)) {
        return false;
    }
    return failureCount < MAX_QUERY_RETRIES;
};

const queryConfig: DefaultOptions = {
    mutations: {
        retry: (failureCount, error) => {
            if (process.env.NODE_ENV !== 'production') {
                return false;
            }
            if (isAuthOrNotFound(error)) {
                return false;
            }
            return failureCount < MAX_MUTATION_RETRIES;
        },
        retryDelay: jitteredRetryDelay,
    },
    queries: {
        // Cache list/detail responses long enough that re-entering a view
        // doesn't refetch. Real-time queries (e.g. now-playing) override
        // staleTime locally where shorter freshness is required.
        gcTime: 1000 * 60 * 30, // 30 minutes
        // With networkMode left at the default 'online', paused queries
        // auto-refetch when our onlineManager flips back to online (below).
        refetchOnReconnect: true,
        refetchOnWindowFocus: false,
        retry: retryQuery,
        retryDelay: jitteredRetryDelay,
        staleTime: 1000 * 60 * 5, // 5 minutes
        throwOnError: (error: any) => {
            return error?.response?.status >= 500;
        },
    },
};

// Drive TanStack's pause/resume from the OS link (`navigator.onLine`) ALONE —
// NOT from our combined `getIsOnline()` (which also factors in
// `serverReachable`).
//
// `serverReachable` flips false on a single transport error (a 30s timeout or
// ERR_NETWORK) and can only flip back true from a *successful response*. If it
// gated `onlineManager`, that one blip would pause every query — and a paused
// query never issues a request, so no response can ever arrive to clear the
// flag. The result is a permanent deadlock: search and all other queries stop
// firing requests after a single network hiccup and never self-recover (the
// reported "it doesn't even appear to be searching"). The OS `online` event
// wouldn't rescue it either, since the OS link never actually dropped.
//
// `navigator.onLine` + the window `online`/`offline` events are self-recovering
// (the browser fires `online` when the link returns), so pausing on them is
// safe. Transient server-unreachability is still surfaced to the UX layer via
// the combined `useIsOnline()` signal (NO_NETWORK route, offline indicators)
// and is handled by per-request retries with backoff — those retries succeed
// once the server is back and call `markServerReachable()`, which auto-recovers
// the UX. The durable mutation worker has its own reconnect short-circuit
// (see `cache/mutations.ts`).
onlineManager.setEventListener((setOnline) => {
    const handler = () => setOnline(getNavigatorOnline());
    if (typeof window === 'undefined') {
        setOnline(true);
        return () => {};
    }
    window.addEventListener('online', handler);
    window.addEventListener('offline', handler);
    // Seed the manager with the current snapshot.
    setOnline(getNavigatorOnline());
    return () => {
        window.removeEventListener('online', handler);
        window.removeEventListener('offline', handler);
    };
});

export const queryClient = new QueryClient({
    defaultOptions: queryConfig,
    queryCache,
});

// A play request made offline must fail at once. Left to pause like any other
// query, it would resume on reconnect and change the queue long after the tap.
queryClient.setQueryDefaults(queryKeys.player.fetch(), {
    networkMode: 'always',
    retry: (failureCount, error) => getNavigatorOnline() && retryQuery(failureCount, error),
});

// Global query timing (perf instrument). Logs EVERY fetch's duration, outcome,
// and whether it was cancelled mid-flight (the fetch ended while the query was
// still `pending` — an observer unmounted or a refetch superseded it). This is
// the single highest-signal perf surface: it captures every data fetch (detail,
// list, top-songs, search, …) without touching each query site. Disable with
// `localStorage.setItem('perfLog','off')`.
const queryFetchStart = new WeakMap<object, number>();
queryCache.subscribe((event) => {
    const query = (event as { query?: any })?.query;
    if (!query?.state) return;
    if (query.state.fetchStatus === 'fetching') {
        if (!queryFetchStart.has(query)) queryFetchStart.set(query, perfNow());
        return;
    }
    const start = queryFetchStart.get(query);
    if (start === undefined) return;
    queryFetchStart.delete(query);
    const ms = Math.round(perfNow() - start);
    // A fetch that ended while still `pending` (no data, no error) was
    // cancelled, not completed.
    const outcome = query.state.status === 'pending' ? 'cancelled' : query.state.status;
    perfLog('query', {
        key: perfQueryKey(query.queryKey),
        ms,
        observers: query.getObserversCount?.() ?? 0,
        outcome,
    });
});

export type InfiniteQueryHookArgs<T> = {
    options?: UseInfiniteQueryOptions;
    query: T;
    serverId: string | undefined;
};

export type MutationHookArgs = {
    options?: MutationOptions;
};

export type MutationOptions = {
    mutationKey: UseMutationOptions['mutationKey'];
    onError?: (err: any) => void;
    onSettled?: any;
    onSuccess?: any;
    retry?: UseQueryOptions['retry'];
    retryDelay?: UseQueryOptions['retryDelay'];
    useErrorBoundary?: boolean;
};

export type QueryHookArgs<T> = {
    options?: UseQueryHookOptions;
    query: T;
    serverId: string;
};

type UseQueryHookOptions = {
    enabled?: boolean;
    gcTime?: QueryOptions['gcTime'];
    // initialData?: UseQueryOptions['initialData'];
    // initialDataUpdatedAt?: UseQueryOptions['initialDataUpdatedAt'];
    meta?: UseQueryOptions['meta'];
    networkMode?: UseQueryOptions['networkMode'];
    notifyOnChangeProps?: UseQueryOptions['notifyOnChangeProps'];
    placeholderData?: (prev: any) => any;
    // queryFn?: UseQueryOptions['queryFn'];
    queryKey?: UseQueryOptions['queryKey'];
    queryKeyHashFn?: UseQueryOptions['queryKeyHashFn'];
    refetchInterval?: number;
    refetchIntervalInBackground?: UseQueryOptions['refetchIntervalInBackground'];
    refetchOnMount?: boolean;
    refetchOnReconnect?: boolean;
    refetchOnWindowFocus?: boolean;
    retry?: UseQueryOptions['retry'];
    retryDelay?: UseQueryOptions['retryDelay'];
    retryOnMount?: UseQueryOptions['retryOnMount'];
    // select?: UseQueryOptions['select'];
    staleTime?: number;
    structuralSharing?: UseQueryOptions['structuralSharing'];
    subscribed?: UseQueryOptions['subscribed'];
    throwOnError?: boolean;
};
