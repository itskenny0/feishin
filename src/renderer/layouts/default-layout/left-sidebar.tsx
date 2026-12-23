import { lazy, Suspense, useRef } from 'react';

import styles from './left-sidebar.module.css';

import { ResizeHandle } from '/@/renderer/features/shared/components/resize-handle';
import { useIsBigTablet, useIsTabletShell } from '/@/renderer/hooks/use-breakpoint';
import { useAppStore } from '/@/renderer/store';

const CollapsedSidebar = lazy(() =>
    import('/@/renderer/features/sidebar/components/collapsed-sidebar').then((module) => ({
        default: module.CollapsedSidebar,
    })),
);

const Sidebar = lazy(() =>
    import('/@/renderer/features/sidebar/components/sidebar').then((module) => ({
        default: module.Sidebar,
    })),
);

interface LeftSidebarProps {
    isResizing: boolean;
    startResizing: (direction: 'left' | 'right', mouseEvent?: MouseEvent) => void;
}

export const LeftSidebar = ({ isResizing, startResizing }: LeftSidebarProps) => {
    const sidebarRef = useRef<HTMLDivElement | null>(null);
    const storedCollapsed = useAppStore((state) => state.sidebar.collapsed);
    /*
     * Tablet-shell override — across the whole 768–1199px desktop-shell
     * tablet tier the stored 260px+ sidebar is too wide for the viewport,
     * so the rail is forced to its 80px collapsed form. Resize handle is
     * suppressed too: dragging it open at this width would just put the
     * user back where they came from once they navigated.
     *
     * Mirrors the same override in main-content.tsx.
     */
    const isTabletShell = useIsTabletShell();
    const collapsed = isTabletShell ? true : storedCollapsed;
    // main-content.module.css caps the expanded sidebar at 240px up to 1280px, below
    // the narrowest width a drag can set, so the handle only works from the rail.
    const isWidthCapped = useIsBigTablet();

    return (
        <aside className={styles.container} id="sidebar">
            {!isTabletShell && (collapsed || !isWidthCapped) && (
                <ResizeHandle
                    isResizing={isResizing}
                    // pointerdown (not mousedown) so the gesture fires on touch
                    // devices too. preventDefault stops the browser from
                    // hijacking the gesture as a scroll on touch.
                    onPointerDown={(e) => {
                        e.preventDefault();
                        startResizing('left');
                    }}
                    placement="right"
                    ref={sidebarRef}
                />
            )}
            <Suspense fallback={<></>}>{collapsed ? <CollapsedSidebar /> : <Sidebar />}</Suspense>
        </aside>
    );
};
