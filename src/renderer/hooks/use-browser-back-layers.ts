import { Capacitor } from '@capacitor/core';
import isElectron from 'is-electron';
import { useEffect } from 'react';
import { useLocation } from 'react-router';

import { useBottomSheetStore } from '/@/renderer/features/jellyfin-remote-target/components/bottom-sheet/bottom-sheet-store';
import {
    dismissDomOverlayForBack,
    dismissStoreLayerForBack,
    isSettingsRoute,
} from '/@/renderer/hooks/use-android-native';
import { useAppStore, useFullScreenPlayerStore, useSettingsStore } from '/@/renderer/store';

/**
 * Browser back for the mobile shell on web / PWA: the counterpart of
 * useAndroidBackButton, which gets a native event instead.
 *
 * The fullscreen player, bottom sheets and the settings drill-down live in
 * stores, so the browser knows nothing about them. This keeps one extra history
 * entry per open layer (`backLayer` in history.state counts them for the current
 * page). Back then pops an entry instead of the page and closes the top layer.
 *
 * The entries copy the router's own state and URL and are pushed directly, not
 * through navigate(): location.key stays the same, so the page underneath does
 * not re-render and keeps its scroll position, which is stored per key.
 */

// Lets a link tapped inside a layer navigate first: history.go() is async and
// would otherwise step back from the page the link just opened.
const POP_DELAY_MS = 50;
// How long a step ahead may take before it counts as the end of history.
const STEP_AHEAD_TIMEOUT_MS = 300;

const isEnabled = !isElectron() && !Capacitor.isNativePlatform();

let popTimer: ReturnType<typeof setTimeout> | undefined;
let position = 0;
let movedForward = false;

const historyLevel = (): number => window.history.state?.backLayer ?? 0;

/** Orders the entries: the router's page index first, then the layer. */
const historyPosition = (): number => (window.history.state?.idx ?? 0) * 100 + historyLevel();

/** How many back presses dismissStoreLayerForBack needs to close everything. */
const openLayers = (): number => {
    const { activeTab, expanded, visualizerExpanded } = useFullScreenPlayerStore.getState();
    // The player also registers a dismiss callback; it is counted below.
    let count = useBottomSheetStore
        .getState()
        .dismissStack.filter((entry) => entry.id !== 'mobile-fullscreen-player').length;

    if (visualizerExpanded) count += 1;
    if (expanded) count += activeTab === 'queue' || activeTab === 'lyrics' ? 2 : 1;
    if (useAppStore.getState().commandPalette.opened) count += 1;

    if (isSettingsRoute()) {
        const { tab, tabSubpage } = useSettingsStore.getState();
        if (tab) count += 1;
        if (tabSubpage) count += 1;
    }

    return count;
};

/** Steps off entries whose layer was closed by a button or left through a link. */
const leaveUnusedEntries = () => {
    const unused = historyLevel() - openLayers();
    if (unused <= 0) return;

    if (movedForward) {
        // The page that link opened lies ahead. At the end of history this step
        // does nothing, and the timer goes back instead.
        movedForward = false;
        window.history.go(1);
        popTimer = setTimeout(leaveUnusedEntries, STEP_AHEAD_TIMEOUT_MS);
        return;
    }
    window.history.go(-unused);
};

/** Brings the history entries in line with the open layers. */
const syncHistory = () => {
    clearTimeout(popTimer);

    for (let level = historyLevel(); level < openLayers(); level += 1) {
        window.history.pushState({ ...window.history.state, backLayer: level + 1 }, '');
        movedForward = false;
    }
    position = historyPosition();

    if (historyLevel() > openLayers()) {
        popTimer = setTimeout(leaveUnusedEntries, POP_DELAY_MS);
    }
};

const handlePopState = () => {
    movedForward = historyPosition() > position;
    position = historyPosition();

    if (openLayers() > historyLevel()) {
        // The player slides out before it reports closed, so the count catches
        // up later. A menu or modal on top is not counted: closing it leaves
        // every layer open and the popped entry has to come back.
        if (!dismissDomOverlayForBack()) {
            dismissStoreLayerForBack();
            return;
        }
    }
    syncHistory();
};

export const useBrowserBackLayers = () => {
    const { key } = useLocation();

    useEffect(() => {
        if (!isEnabled) return;

        // Capture: before the router re-renders and the effect below runs.
        window.addEventListener('popstate', handlePopState, true);
        const unsubscribe = [
            useAppStore.subscribe(syncHistory),
            useBottomSheetStore.subscribe(syncHistory),
            useFullScreenPlayerStore.subscribe(syncHistory),
            useSettingsStore.subscribe(syncHistory),
        ];

        return () => {
            clearTimeout(popTimer);
            window.removeEventListener('popstate', handlePopState, true);
            unsubscribe.forEach((unsub) => unsub());
        };
    }, []);

    // A link navigation starts a new page with no layer entries.
    useEffect(() => {
        if (isEnabled) syncHistory();
    }, [key]);
};
