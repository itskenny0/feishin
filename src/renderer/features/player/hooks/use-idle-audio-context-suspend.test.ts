import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    AUDIO_CONTEXT_IDLE_MS,
    useIdleAudioContextSuspend,
} from '/@/renderer/features/player/hooks/use-idle-audio-context-suspend';
import { WebAudio } from '/@/shared/types/types';

class FakeContext extends EventTarget {
    resume = vi.fn(async () => this.setState('running'));
    state = 'running';
    suspend = vi.fn(async () => this.setState('suspended'));

    private setState(state: string) {
        if (this.state === state) return;
        this.state = state;
        this.dispatchEvent(new Event('statechange'));
    }
}

const setup = (isPlaying: boolean, gains: unknown[] = [{}, {}]) => {
    const context = new FakeContext();
    const webAudio = { context, gains } as unknown as WebAudio;
    const view = renderHook(({ playing }) => useIdleAudioContextSuspend(webAudio, playing), {
        initialProps: { playing: isPlaying },
    });
    return { context, setPlaying: (playing: boolean) => view.rerender({ playing }) };
};

describe('useIdleAudioContextSuspend', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('suspends an idle context and resumes it when playback starts', () => {
        const { context, setPlaying } = setup(false);

        vi.advanceTimersByTime(AUDIO_CONTEXT_IDLE_MS);
        expect(context.state).toBe('suspended');

        setPlaying(true);
        expect(context.state).toBe('running');

        vi.advanceTimersByTime(AUDIO_CONTEXT_IDLE_MS * 10);
        expect(context.state).toBe('running');
    });

    it('does not suspend during a short pause', () => {
        const { context, setPlaying } = setup(true);

        setPlaying(false);
        vi.advanceTimersByTime(AUDIO_CONTEXT_IDLE_MS - 1);
        setPlaying(true);
        vi.advanceTimersByTime(AUDIO_CONTEXT_IDLE_MS);

        expect(context.suspend).not.toHaveBeenCalled();
    });

    it('suspends again after a click resumed the context while nothing plays', () => {
        const { context } = setup(false);
        vi.advanceTimersByTime(AUDIO_CONTEXT_IDLE_MS);

        void context.resume();
        expect(context.state).toBe('running');
        vi.advanceTimersByTime(AUDIO_CONTEXT_IDLE_MS);

        expect(context.state).toBe('suspended');
    });

    it('leaves the visualizer capture context alone', () => {
        const { context } = setup(false, []);
        vi.advanceTimersByTime(AUDIO_CONTEXT_IDLE_MS);
        expect(context.state).toBe('running');
    });
});
