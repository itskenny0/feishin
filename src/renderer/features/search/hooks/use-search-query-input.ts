import debounce from 'lodash/debounce';
import { ChangeEvent, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Debounced `onChange` for a search field that writes `?query=`. A write still
 * pending on unmount is dropped: flushing it would navigate back to the search
 * page the user has just left.
 */
export const useSearchQueryInput = (navigationId: string) => {
    const [, setSearchParams] = useSearchParams();

    // `setSearchParams` changes identity with the URL, so the debounced function
    // reads the latest one here instead of being rebuilt (which would cancel a
    // keystroke typed between two URL updates).
    const writeRef = useRef<(query: string) => void>(() => {});

    useEffect(() => {
        writeRef.current = (query) =>
            setSearchParams({ query }, { replace: true, state: { navigationId } });
    }, [navigationId, setSearchParams]);

    const handleChange = useMemo(
        () => debounce((e: ChangeEvent<HTMLInputElement>) => writeRef.current(e.target.value), 200),
        [],
    );

    useEffect(() => () => handleChange.cancel(), [handleChange]);

    return handleChange;
};
