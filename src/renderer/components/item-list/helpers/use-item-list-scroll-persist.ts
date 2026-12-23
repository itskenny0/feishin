import { useCallback, useMemo } from 'react';
import { useLocation, useNavigationType } from 'react-router';

import { useScrollStore } from '/@/renderer/store/scroll.store';

interface UseItemListScrollPersistProps {
    enabled: boolean;
    // Set by lists whose offset is not in pixels, so that switching the display
    // type of a page never reads an offset in the wrong unit.
    scope?: string;
}

export const useItemListScrollPersist = ({
    enabled,
    scope = '',
}: UseItemListScrollPersistProps) => {
    const location = useLocation();
    const navigationType = useNavigationType();
    const key = location.key + scope;
    const setOffset = useScrollStore((s) => s.setOffset);
    const getOffset = useScrollStore((s) => s.getOffset);

    const scrollOffset = useMemo(() => {
        if (navigationType !== 'POP') return undefined;
        return getOffset(key);
    }, [getOffset, key, navigationType]);

    const handleOnScrollEnd = useCallback(
        (offset: number) => {
            if (!enabled) return;
            setOffset(key, offset);
        },
        [enabled, key, setOffset],
    );

    return { handleOnScrollEnd, scrollOffset };
};
