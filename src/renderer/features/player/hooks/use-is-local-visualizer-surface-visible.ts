import { useIsMobileShell, useIsTabletRange } from '/@/renderer/hooks/use-breakpoint';
import {
    useFullScreenPlayerActiveTab,
    useFullScreenPlayerExpanded,
    useFullScreenPlayerVisualizerExpanded,
    usePlaybackSettings,
    useShowVisualizerInSidebar,
    useSidebarRightExpanded,
    useSideQueueType,
} from '/@/renderer/store';

export function useIsLocalVisualizerSurfaceVisible(): boolean {
    const { webAudio: webAudioEnabled } = usePlaybackSettings();
    const showVisualizerInSidebar = useShowVisualizerInSidebar();
    const rightSidebarExpanded = useSidebarRightExpanded();
    const sideQueueType = useSideQueueType();
    const activeTab = useFullScreenPlayerActiveTab();
    const expanded = useFullScreenPlayerExpanded();
    const visualizerExpanded = useFullScreenPlayerVisualizerExpanded();

    const isMobileShell = useIsMobileShell();
    const isTabletRange = useIsTabletRange();

    // Same conditions the queue (and visualizer) panel of RightSidebar is mounted under.
    const sidebarVisualizer =
        !isMobileShell &&
        !isTabletRange &&
        rightSidebarExpanded &&
        sideQueueType === 'sideQueue' &&
        showVisualizerInSidebar &&
        webAudioEnabled;
    const fullScreenPlayerVisualizerTab = expanded && activeTab === 'visualizer' && webAudioEnabled;
    const fullScreenVisualizerOverlay = visualizerExpanded && webAudioEnabled;

    return sidebarVisualizer || fullScreenPlayerVisualizerTab || fullScreenVisualizerOverlay;
}
