import { describe, expect, it } from 'vitest';

import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';

describe('remote-target-store reconcileSession', () => {
    it('updates sessionId without clearing mirrored now-playing', () => {
        const { actions } = useRemoteTargetStore.getState();
        actions.setTarget({
            capabilities: ['PlayPause'],
            deviceId: 'dev-1',
            deviceName: 'Living Room',
            sessionId: 'sess-A',
        });
        actions.setMirrored({
            nowPlayingItem: { id: 'song-1', name: 'Test' } as never,
        });

        actions.reconcileSession({
            capabilities: ['PlayPause', 'Seek'],
            deviceName: 'Living Room',
            sessionId: 'sess-B',
        });

        const state = useRemoteTargetStore.getState();
        expect(state.sessionId).toBe('sess-B');
        expect(state.mirrored.capabilities).toEqual(['PlayPause', 'Seek']);
        expect(state.mirrored.nowPlayingItem).toEqual({ id: 'song-1', name: 'Test' });
        expect(state.targetDeviceId).toBe('dev-1');

        actions.clearTarget();
    });
});

describe('remote-target-store applyMirrorFromServer', () => {
    it('keeps references across equal frames and still takes richer data for the same song', () => {
        const { actions } = useRemoteTargetStore.getState();
        const frame = (name = '') => ({
            capabilities: ['SetVolume'],
            nowPlayingItem: { id: 'a', name } as never,
            queue: [{ id: 'a', name }, { id: 'b' }] as never,
            upcomingItemIds: ['b'],
        });

        actions.applyMirrorFromServer(frame());
        const first = useRemoteTargetStore.getState().mirrored;
        actions.applyMirrorFromServer(frame());
        const second = useRemoteTargetStore.getState().mirrored;
        expect(second.capabilities).toBe(first.capabilities);
        expect(second.nowPlayingItem).toBe(first.nowPlayingItem);
        expect(second.queue).toBe(first.queue);
        expect(second.upcomingItemIds).toBe(first.upcomingItemIds);

        // An id-only stub is replaced once the full song has been fetched.
        actions.applyMirrorFromServer(frame('Full title'));
        const third = useRemoteTargetStore.getState().mirrored;
        expect(third.nowPlayingItem?.name).toBe('Full title');
        expect(third.queue[0].name).toBe('Full title');

        actions.clearTarget();
    });
});
