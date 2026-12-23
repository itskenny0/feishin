import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { ReactNode } from 'react';
import { HashRouter, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useBottomSheetStore } from '/@/renderer/features/jellyfin-remote-target/components/bottom-sheet/bottom-sheet-store';
import { useBrowserBackLayers } from '/@/renderer/hooks/use-browser-back-layers';
import { useFullScreenPlayerStore, useSettingsStore } from '/@/renderer/store';

const player = () => useFullScreenPlayerStore.getState();
const level = () => window.history.state?.backLayer ?? 0;
const route = () => window.location.hash;

const traverse = (delta: -1 | 1) =>
    act(async () => {
        const popped = new Promise((resolve) =>
            window.addEventListener('popstate', resolve, { once: true }),
        );
        window.history.go(delta);
        await popped;
    });
const back = () => traverse(-1);
const forward = () => traverse(1);

const setup = async () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
        <HashRouter useTransitions={false}>{children}</HashRouter>
    );
    const { result } = renderHook(
        () => {
            useBrowserBackLayers();
            return useNavigate();
        },
        { wrapper },
    );
    await act(async () => result.current('/albums'));
    return result.current;
};

describe('useBrowserBackLayers', () => {
    beforeEach(async () => {
        window.location.hash = '#/';
        // The hash change itself emits an async popstate.
        await new Promise((resolve) => setTimeout(resolve, 20));
        player().actions.setStore({ activeTab: 'player', expanded: false });
        useSettingsStore.getState().actions.setSettings({ tab: '', tabSubpage: '' });
    });

    afterEach(() => {
        cleanup();
        useBottomSheetStore.getState().remove('mobile-fullscreen-player');
    });

    it('closes the queue, then the player, then leaves the page', async () => {
        await setup();
        act(() => player().actions.setStore({ expanded: true }));
        act(() => player().actions.setStore({ activeTab: 'queue' }));
        expect(level()).toBe(2);

        // Stands in for the player component, which slides out first.
        useBottomSheetStore.getState().push('mobile-fullscreen-player', () => {
            if (player().activeTab === 'queue') player().actions.setStore({ activeTab: 'player' });
            else setTimeout(() => player().actions.setStore({ expanded: false }), 100);
        });
        await back();
        expect(player()).toMatchObject({ activeTab: 'player', expanded: true });
        expect(route()).toBe('#/albums');
        expect(level()).toBe(1);

        await back();
        await waitFor(() => expect(player().expanded).toBe(false));
        expect(route()).toBe('#/albums');

        await back();
        expect(route()).toBe('#/');
    });

    it('drops its entry when the player is closed by a button', async () => {
        await setup();
        act(() => player().actions.setStore({ expanded: true }));
        act(() => player().actions.setStore({ expanded: false }));
        await waitFor(() => expect(level()).toBe(0));
        expect(route()).toBe('#/albums');

        // Nothing lies ahead of the unused entry, so forward must not stay on it.
        await forward();
        await waitFor(() => expect(level()).toBe(0));
        expect(route()).toBe('#/albums');

        await back();
        expect(route()).toBe('#/');
    });

    it('keeps a page opened from the player and returns to the page below it', async () => {
        const navigate = await setup();
        act(() => player().actions.setStore({ expanded: true }));
        await act(async () => {
            player().actions.setStore({ expanded: false });
            navigate('/artist');
        });
        await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
        expect(route()).toBe('#/artist');

        await back();
        await waitFor(() => expect(level()).toBe(0));
        expect(route()).toBe('#/albums');
        await back();
        expect(route()).toBe('#/');
    });

    it('goes forward again to a page opened from two layers deep', async () => {
        const navigate = await setup();
        act(() => player().actions.setStore({ activeTab: 'queue', expanded: true }));
        expect(level()).toBe(2);
        await act(async () => {
            player().actions.setStore({ activeTab: 'player', expanded: false });
            navigate('/artist');
        });
        await back();
        await waitFor(() => expect(level()).toBe(0));
        expect(route()).toBe('#/albums');

        await forward();
        await waitFor(() => expect(route()).toBe('#/artist'));
        await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
        expect(route()).toBe('#/artist');
    });

    it('walks up the settings drill-down before leaving settings', async () => {
        const navigate = await setup();
        await act(async () => navigate('/settings'));
        act(() =>
            useSettingsStore.getState().actions.setSettings({
                general: { mobileShellForce: true },
                tab: 'general',
                tabSubpage: 'x',
            }),
        );
        expect(level()).toBe(2);
        await back();
        expect(useSettingsStore.getState()).toMatchObject({ tab: 'general', tabSubpage: '' });
        await back();
        expect(useSettingsStore.getState().tab).toBe('');
        expect(route()).toBe('#/settings');
        await back();
        expect(route()).toBe('#/albums');
    });
});
