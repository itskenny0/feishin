import { useEffect } from 'react';

import { WebAudio } from '/@/shared/types/types';

export const AUDIO_CONTEXT_IDLE_MS = 30_000;

// Phones and tablets, as an app or in a browser (an iPad reports itself as a Mac). Their
// audio-session rules around the lock screen make a resume from the background uncertain.
const IS_MOBILE_DEVICE =
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/**
 * A running AudioContext renders silence on an audio thread for as long as the app is open,
 * so suspend it once playback has been idle for a while and resume it when playback starts.
 */
export const useIdleAudioContextSuspend = (webAudio: undefined | WebAudio, isPlaying: boolean) => {
    useEffect(() => {
        // A context without gains belongs to the visualizer's system-audio capture.
        if (!webAudio || webAudio.gains.length === 0 || IS_MOBILE_DEVICE) return undefined;
        const { context } = webAudio;

        if (isPlaying) {
            // Unconditional: a suspend() still in flight reports 'running'.
            if (context.state !== 'closed') context.resume().catch(() => {});
            return undefined;
        }

        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        // Re-armed on every state change, because the first click or key press resumes the
        // context (autoplay unlock) even when nothing is playing.
        const armIdleTimer = () => {
            clearTimeout(idleTimer);
            if (context.state !== 'running') return;
            idleTimer = setTimeout(() => {
                context.suspend().catch(() => {});
            }, AUDIO_CONTEXT_IDLE_MS);
        };

        armIdleTimer();
        context.addEventListener('statechange', armIdleTimer);

        return () => {
            clearTimeout(idleTimer);
            context.removeEventListener('statechange', armIdleTimer);
        };
    }, [isPlaying, webAudio]);
};
