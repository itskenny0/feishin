import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useIsLocalVisualizerSurfaceVisible } from './use-is-local-visualizer-surface-visible';

import { useAppStore, useSettingsStore } from '/@/renderer/store';

const breakpoint = vi.hoisted(() => ({ isMobileShell: false, isTabletRange: false }));
vi.mock('/@/renderer/hooks/use-breakpoint', async (importOriginal) => ({
    ...(await importOriginal<typeof import('/@/renderer/hooks/use-breakpoint')>()),
    useIsMobileShell: () => breakpoint.isMobileShell,
    useIsTabletRange: () => breakpoint.isTabletRange,
}));

const isVisible = () => renderHook(() => useIsLocalVisualizerSurfaceVisible()).result.current;

afterEach(() => {
    breakpoint.isMobileShell = false;
    breakpoint.isTabletRange = false;
});

it('counts the sidebar visualizer only while the queue sidebar is on screen', () => {
    useSettingsStore.getState().actions.setSettings({
        general: { showVisualizerInSidebar: true, sideQueueType: 'sideQueue' },
        playback: { webAudio: true },
    });
    const { setSideBar } = useAppStore.getState().actions;

    setSideBar({ rightExpanded: false });
    expect(isVisible()).toBe(false);

    setSideBar({ rightExpanded: true });
    expect(isVisible()).toBe(true);

    breakpoint.isTabletRange = true;
    expect(isVisible()).toBe(false);

    breakpoint.isTabletRange = false;
    breakpoint.isMobileShell = true;
    expect(isVisible()).toBe(false);
});
