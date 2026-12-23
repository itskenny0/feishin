import { MantineProvider } from '@mantine/core';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';
import { MobileFullscreenPlayerVolume } from '/@/renderer/features/player/components/mobile-fullscreen-player-volume';

const { onChange, setVolume } = vi.hoisted(() => ({
    onChange: { current: undefined as ((value: number) => void) | undefined },
    setVolume: vi.fn(),
}));

vi.mock('/@/renderer/features/player/context/player-context', () => ({
    usePlayer: () => ({ mediaToggleMute: vi.fn(), setVolume }),
}));
vi.mock('/@/renderer/store', () => ({ usePlayerMuted: () => false }));
vi.mock('/@/renderer/features/player/components/playerbar-slider', () => ({
    CustomPlayerbarSlider: (props: { onChange: (value: number) => void; value: number }) => {
        onChange.current = props.onChange;
        return <div data-testid="slider">{props.value}</div>;
    },
}));

const mirrorVolume = (volume: number) =>
    act(() =>
        useRemoteTargetStore.getState().actions.applyMirrorFromServer({ playState: { volume } }),
    );

afterEach(() => {
    cleanup();
    setVolume.mockClear();
    useRemoteTargetStore.getState().actions.clearTarget();
});

describe('MobileFullscreenPlayerVolume', () => {
    it('sends a volume only when the user drags, not when the target reports one', () => {
        render(
            <MantineProvider>
                <MobileFullscreenPlayerVolume />
            </MantineProvider>,
        );

        act(() =>
            useRemoteTargetStore.getState().actions.setTarget({
                capabilities: ['SetVolume'],
                deviceId: 'dev-1',
                deviceName: 'TV',
                sessionId: 'sess-1',
            }),
        );
        mirrorVolume(30);

        expect(screen.getByTestId('slider').textContent).toBe('30');
        expect(setVolume).not.toHaveBeenCalled();

        act(() => onChange.current?.(45));

        expect(setVolume.mock.calls).toEqual([[45]]);
        expect(screen.getByTestId('slider').textContent).toBe('45');
    });
});
