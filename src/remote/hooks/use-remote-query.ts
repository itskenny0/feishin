import { nanoid } from 'nanoid/non-secure';
import { useEffect, useMemo, useRef, useState } from 'react';

import { useSend } from '/@/remote/store';
import { ClientEvent } from '/@/shared/types/remote-types';

// Just past the main process's 15s REQUEST_TIMEOUT_MS. Its timeout error
// carries no requestId, so nothing else ever ends a request it gave up on.
const REQUEST_TIMEOUT_MS = 16000;

interface RemoteQueryResponse<TItem> {
    hasMore?: boolean;
    items: TItem[];
    requestId: null | string;
}

interface UseRemoteQueryOptions<TItem> {
    event: 'albums-request' | 'playlists-request' | 'radio-request' | 'tracks-request';
    pageSize?: number;
    response: RemoteQueryResponse<TItem>;
    searchTerm?: string;
}

/**
 * Shared request/response plumbing for Tracks/Albums/Playlists/Radio browsing —
 * generates a requestId per request, discards responses that don't match the
 * most recently issued request for the current search/page (so a slow
 * response to an earlier keystroke can't clobber a newer search's results),
 * and accumulates pages locally (the store only ever holds the latest
 * response, not the running list).
 */
export function useRemoteQuery<TItem>({
    event,
    pageSize = 30,
    response,
    searchTerm,
}: UseRemoteQueryOptions<TItem>) {
    const send = useSend();
    const requestIdRef = useRef('');
    const modeRef = useRef<'append' | 'replace'>('replace');
    // Items are tagged with the event they answered: on the first render after
    // `event` changes the old ones are still here, and must not reach the new
    // view's rows.
    const [result, setResult] = useState<{ event: string; items: TItem[] }>({ event, items: [] });
    const items = useMemo(() => (result.event === event ? result.items : []), [event, result]);
    // The requestId in flight. Starts non-null because mounting always sends
    // one, so the first render must not look like an empty result.
    const [pendingRequestId, setPendingRequestId] = useState<null | string>('');
    const isLoading = pendingRequestId !== null || result.event !== event;

    const sendRequest = (requestId: string, startIndex: number) => {
        setPendingRequestId(requestId);
        send({ event, limit: pageSize, requestId, searchTerm, startIndex } as ClientEvent);
    };

    // New search (or first mount): reset and fetch from the start.
    useEffect(() => {
        const requestId = nanoid();
        requestIdRef.current = requestId;
        modeRef.current = 'replace';
        setResult({ event, items: [] });
        sendRequest(requestId, 0);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [event, searchTerm]);

    useEffect(() => {
        if (!response.requestId || response.requestId !== requestIdRef.current) return;
        setPendingRequestId(null);
        setResult((prev) => ({
            event: prev.event,
            items:
                modeRef.current === 'replace' ? response.items : [...prev.items, ...response.items],
        }));
    }, [response]);

    useEffect(() => {
        if (pendingRequestId === null) return;
        const timeout = setTimeout(() => setPendingRequestId(null), REQUEST_TIMEOUT_MS);
        return () => clearTimeout(timeout);
    }, [pendingRequestId]);

    const loadMore = () => {
        if (isLoading) return;
        const requestId = nanoid();
        requestIdRef.current = requestId;
        modeRef.current = 'append';
        sendRequest(requestId, items.length);
    };

    return {
        hasMore: response.hasMore ?? false,
        isLoading,
        items,
        loadMore,
    };
}
