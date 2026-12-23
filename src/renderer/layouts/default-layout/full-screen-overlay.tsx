import { AnimatePresence } from 'motion/react';
import { lazy, Suspense, useEffect } from 'react';

import { useFullScreenPlayerExpanded } from '/@/renderer/store';
import { preloadWhenIdle } from '/@/renderer/utils/preload-when-idle';

// Only rendered when expanded, and it pulls in the whole item table, so it stays
// out of the startup chunk and is preloaded once the app is idle.
const loadFullScreenPlayer = () =>
    import('/@/renderer/features/player/components/full-screen-player');
const FullScreenPlayer = lazy(() =>
    loadFullScreenPlayer().then((m) => ({ default: m.FullScreenPlayer })),
);

export const FullScreenOverlay = () => {
    const isFullScreenPlayerExpanded = useFullScreenPlayerExpanded();

    useEffect(() => preloadWhenIdle([loadFullScreenPlayer]), []);

    return (
        <AnimatePresence initial={false}>
            {isFullScreenPlayerExpanded && (
                <Suspense fallback={null}>
                    <FullScreenPlayer />
                </Suspense>
            )}
        </AnimatePresence>
    );
};
