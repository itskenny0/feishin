import { useEffect, useRef } from 'react';

import { useBottomSheetStore } from '/@/renderer/features/jellyfin-remote-target/components/bottom-sheet/bottom-sheet-store';
import { MOBILE_SHELL_QUERY } from '/@/renderer/hooks/use-breakpoint';
import { useHotkeys } from '/@/renderer/hooks/use-hotkeys';
import {
    useAppStore,
    useFullScreenPlayerStore,
    usePlayerActions,
    usePlayerStatus,
    useSettingsStore,
} from '/@/renderer/store';
import { PlayerStatus } from '/@/shared/types/types';

/**
 * Android-native helpers. All of these are no-ops when running outside the
 * Capacitor WebView (i.e. in Electron or the plain web build), so they're
 * safe to mount unconditionally from app.tsx.
 *
 * Most hooks gate on Capacitor.getPlatform() === 'android' (via isAndroid)
 * because their behaviour is Android-specific: the status-bar hook calls
 * setOverlaysWebView({ overlay: false }) - correct on Android but wrong on iOS
 * (where we want the WebView edge-to-edge). The Android fallback insets are set
 * in main.tsx. iOS gets its own equivalents
 * in use-ios-native.ts. The one exception is useAndroidKeepAwake, which is
 * genuinely cross-platform (the keep-awake plugin has an iOS implementation
 * and holding the screen on during playback is desirable on both), so it
 * gates on the broader isNative().
 *
 * Each hook resolves the plugin lazily via dynamic import — this keeps the
 * web/Electron bundles from pulling Capacitor plugin code they don't need.
 */

const importCapacitorCore = () => import('@capacitor/core');

const isNative = async () => {
    try {
        const { Capacitor } = await importCapacitorCore();
        return Capacitor.isNativePlatform();
    } catch {
        return false;
    }
};

const isAndroid = async () => {
    try {
        const { Capacitor } = await importCapacitorCore();
        return Capacitor.getPlatform() === 'android';
    } catch {
        return false;
    }
};

/**
 * Status bar: dark icons on a black background so the OS strip matches the
 * app's dark theme instead of showing the WebView default.
 *
 * Also toggles status-bar visibility based on the fullscreen player /
 * visualizer state subscribed from the fullscreen-player store. When
 * either overlay is open, hide the OS status bar so the immersive view
 * truly covers the screen; on close, restore it. We subscribe via
 * useFullScreenPlayerStore.getState() + subscribe so the effect doesn't
 * tear down on every store change.
 *
 * Also re-applies style/background/overlay settings on app resume — Android
 * frequently drops them when the user backgrounds the app and the system
 * recycles the WebView (especially under low-memory or battery saver),
 * leaving the OS strip with the wrong text colour on next foreground.
 */
export const useAndroidStatusBar = () => {
    useEffect(() => {
        let cancelled = false;
        let StatusBarApi: null | typeof import('@capacitor/status-bar').StatusBar = null;
        let StyleEnum: null | typeof import('@capacitor/status-bar').Style = null;
        let resumeHandle: null | { remove: () => Promise<void> } = null;

        const applyStatusBar = async () => {
            try {
                if (!(await isAndroid())) return;
                if (cancelled) return;
                const { StatusBar, Style } = await import('@capacitor/status-bar');
                if (cancelled) return;
                StatusBarApi = StatusBar;
                StyleEnum = Style;
                await StatusBar.setStyle({ style: Style.Dark });
                await StatusBar.setBackgroundColor({ color: '#000000' });
                await StatusBar.setOverlaysWebView({ overlay: false });
            } catch (error) {
                console.warn('[android] status bar setup failed:', error);
            }
        };

        void applyStatusBar();

        let lastHidden = false;
        const sync = (hidden: boolean) => {
            if (!StatusBarApi || hidden === lastHidden) return;
            lastHidden = hidden;
            try {
                if (hidden) {
                    void StatusBarApi.hide();
                } else {
                    void StatusBarApi.show();
                }
            } catch (error) {
                console.warn('[android] status bar visibility toggle failed:', error);
            }
        };

        const unsubFs = useFullScreenPlayerStore.subscribe((state) => {
            sync(state.expanded || state.visualizerExpanded);
        });

        // Re-apply status bar settings whenever the app comes back to the
        // foreground. Several OEM ROMs (and Android 14+ predictive back)
        // strip the style/background/overlay flags during background, so
        // the next foreground would show a light-icon strip on dark
        // chrome unless we re-set them here. Also re-sync visibility to
        // the current overlay state, since the system bar may have been
        // shown by the OS while we were paused.
        const registerLifecycle = async () => {
            try {
                if (!(await isAndroid())) return;
                if (cancelled) return;
                const { App: CapApp } = await import('@capacitor/app');
                if (cancelled) return;
                const handle = await CapApp.addListener('appStateChange', async ({ isActive }) => {
                    if (!isActive) return;
                    try {
                        if (!StatusBarApi || !StyleEnum) return;
                        await StatusBarApi.setStyle({ style: StyleEnum.Dark });
                        await StatusBarApi.setBackgroundColor({ color: '#000000' });
                        await StatusBarApi.setOverlaysWebView({ overlay: false });
                        // Force a re-sync against the live overlay state.
                        const fs = useFullScreenPlayerStore.getState();
                        const shouldHide = fs.expanded || fs.visualizerExpanded;
                        lastHidden = !shouldHide; // flip so sync() actually fires
                        sync(shouldHide);
                    } catch (error) {
                        console.warn('[android] status bar resume re-apply failed:', error);
                    }
                });
                if (cancelled) {
                    void handle.remove();
                    return;
                }
                resumeHandle = handle;
            } catch (error) {
                console.warn('[android] status bar lifecycle listener failed:', error);
            }
        };

        void registerLifecycle();

        return () => {
            cancelled = true;
            unsubFs();
            if (resumeHandle) {
                void resumeHandle.remove();
                resumeHandle = null;
            }
            try {
                void StatusBarApi?.show();
            } catch {
                /* ignore — best-effort restore on unmount */
            }
        };
    }, []);
};

const escapeKeydown = () =>
    new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        code: 'Escape',
        key: 'Escape',
    });

const MANTINE_OVERLAY_SELECTOR =
    '.mantine-Modal-content, .mantine-Drawer-content, .mantine-Popover-dropdown';

/**
 * True while a Radix menu or a visible Mantine modal / drawer / popover is in
 * the DOM. Page-level Escape hotkeys use it to leave a press that closes one of
 * those alone: both libraries close behind an exit transition, so the overlay
 * is still present while the same keydown bubbles up to <html>.
 */
export const isDomOverlayOpen = (): boolean =>
    document.querySelector('[data-radix-menu-content][data-state="open"]') !== null ||
    Array.from(document.querySelectorAll<HTMLElement>(MANTINE_OVERLAY_SELECTOR)).some(
        (el) => el.style.display !== 'none',
    );

/**
 * Escape hotkey for page-level closers (fullscreen player, visualizer) that
 * leaves alone a press which is closing a menu, modal or popover. The open
 * state is read in a window capture listener registered on mount, so it is
 * taken before that overlay's own handlers close (and possibly unmount) it.
 */
export const useOverlayAwareEscape = (handler: () => void) => {
    const overlayOpenRef = useRef(false);

    useEffect(() => {
        const snapshot = (event: KeyboardEvent) => {
            if (event.key === 'Escape') overlayOpenRef.current = isDomOverlayOpen();
        };
        window.addEventListener('keydown', snapshot, true);
        return () => window.removeEventListener('keydown', snapshot, true);
    }, []);

    useHotkeys([
        [
            'Escape',
            (event) => {
                if (event.defaultPrevented || overlayOpenRef.current) return;
                handler();
            },
        ],
    ]);
};

/**
 * Back-gesture step 1: close the topmost DOM-rendered overlay by synthesising
 * Escape. Returns true when a Radix menu or a Mantine modal / drawer /
 * popover was open, i.e. the press is consumed.
 *
 * Open state is read BEFORE dispatching. A closing Radix menu flips to
 * data-state="closed" at once but its popper wrapper lingers through the exit
 * animation, so counting wrappers a frame later missed the close and the same
 * press also ran history.back() (or exited the app at a root route).
 */
export const dismissDomOverlayForBack = (): boolean => {
    const menuOpen =
        document.querySelector('[data-radix-menu-content][data-state="open"]') !== null;
    // Portals append in open order, so the last visible one is the topmost.
    // Hidden (keepMounted / detached-target) overlays carry display: none.
    const overlays = menuOpen
        ? []
        : Array.from(document.querySelectorAll<HTMLElement>(MANTINE_OVERLAY_SELECTOR)).filter(
              (el) => el.style.display !== 'none',
          );
    const topOverlay = overlays[overlays.length - 1];

    if (!topOverlay) {
        // Radix listens on the document; so do the bottom sheets and other
        // ad-hoc Escape closers, which keep receiving it as before.
        document.dispatchEvent(escapeKeydown());
        return menuOpen;
    }

    // Mantine closes modals / drawers from a window capture listener that
    // calls event.target.getAttribute() (it threw for a document-targeted
    // event, so they never closed) and popovers from a capture handler on the
    // dropdown. Dispatch on the overlay itself and stop it there, so it never
    // bubbles to page-level Escape hotkeys (the fullscreen player's minimise
    // binds on <html>) for the same press.
    const stop = (event: Event) => event.stopPropagation();
    topOverlay.addEventListener('keydown', stop);
    topOverlay.dispatchEvent(escapeKeydown());
    topOverlay.removeEventListener('keydown', stop);
    return true;
};

/** On the settings route (HashRouter keeps the route in location.hash). */
export const isSettingsRoute = (): boolean => /^#\/settings(?:[/?]|$)/.test(window.location.hash);

/**
 * Back-gesture steps 1b-4b: dismiss the topmost layer that lives in a store
 * rather than in router history. Returns true when one was open.
 *
 * Reads via getState() so it can run outside React. The stores are STATIC
 * imports: a dynamic import('/@/renderer/store') here made Rollup duplicate the
 * store-index chunk and crash at boot with a TDZ error.
 */
export const dismissStoreLayerForBack = (): boolean => {
    // 1b. Bottom sheets and the mobile fullscreen player render outside the
    //     Radix / Mantine trees and register a dismiss callback instead.
    if (useBottomSheetStore.getState().dismissTop()) return true;

    // 2-3. Overlays that are open but registered no callback.
    const fsState = useFullScreenPlayerStore.getState();
    if (fsState.visualizerExpanded) {
        fsState.actions.setStore({ visualizerExpanded: false, visualizerReturnToPlayer: false });
        return true;
    }
    if (fsState.expanded) {
        fsState.actions.setStore({ expanded: false });
        return true;
    }

    // 4. Command palette.
    const app = useAppStore.getState();
    if (app.commandPalette.opened) {
        app.commandPalette.close();
        return true;
    }

    // 4b. Settings drill-down (category list → subpages list → subpage).
    if (isSettingsRoute()) {
        const settings = useSettingsStore.getState();
        if (settings.tabSubpage) {
            settings.actions.setSettings({ tabSubpage: '' });
            return true;
        }
        // Mobile only - desktop renders the category list as a permanent
        // sidebar, so there's nothing to drill back into.
        const isMobile =
            window.matchMedia(MOBILE_SHELL_QUERY).matches || settings.general.mobileShellForce;
        if (settings.tab && isMobile) {
            settings.actions.setSettings({ tab: '' });
            return true;
        }
    }

    return false;
};

/**
 * Hardware back button. Dismisses open overlays before walking back
 * through router history, in the order Android users expect:
 *
 *   1. Context menus and Mantine modals / drawers / popovers: closed with
 *      a synthetic keydown('Escape'); the press is consumed when one was
 *      open (dismissDomOverlayForBack). Registered dismiss callbacks
 *      (bottom sheets, the mobile fullscreen player) come next.
 *   2. Visualizer overlay — collapse via the FullScreenPlayer store.
 *   3. Fullscreen player overlay — collapse via the same store.
 *   4. Command palette — close via the AppStore opener.
 *   4b. Settings drill-down — when on `/settings`, walk the in-page
 *       `tab` / `tabSubpage` zustand drill (subpage → subpages list →
 *       category list on mobile) instead of falling through to
 *       history.back() and exiting Settings entirely.
 *   5. Router history — if any back-stack exists, pop it.
 *   6. Exit the app — only when the user is at the root with nothing
 *      else open.
 *
 * Each store check is a one-shot read via `getState()` so this hook
 * doesn't re-subscribe / re-register the native listener on every
 * store change.
 */
export const useAndroidBackButton = () => {
    useEffect(() => {
        let cancelled = false;
        let cleanup: (() => void) | null = null;

        const register = async () => {
            try {
                if (!(await isAndroid())) return;
                if (cancelled) return;
                const { App: CapApp } = await import('@capacitor/app');
                if (cancelled) return;

                const handle = await CapApp.addListener('backButton', ({ canGoBack }) => {
                    if (dismissDomOverlayForBack() || dismissStoreLayerForBack()) return;

                    // 5. Router history.
                    if (canGoBack && window.history.length > 1) {
                        window.history.back();
                        return;
                    }

                    // 6. Final fallback.
                    void CapApp.exitApp();
                });

                if (cancelled) {
                    void handle.remove();
                    return;
                }

                cleanup = () => {
                    void handle.remove();
                };
            } catch (error) {
                console.warn('[android] back button listener failed:', error);
            }
        };

        void register();

        return () => {
            cancelled = true;
            if (cleanup) cleanup();
        };
    }, []);
};

/**
 * Force the internal player volume to 100% on Android. We hide the
 * in-app volume slider in the Capacitor build (the OS volume rocker is
 * the single source of truth on a phone), but the underlying audio
 * engine still attenuates by its stored volume value — if the user had
 * previously set 60% on the web build, that 60% would carry over and
 * silently cut the playback level when the same profile syncs to the
 * Android install. Bootstrap it back to 100% once on mount so the OS
 * volume is the only attenuator.
 *
 * No-op outside Capacitor Android; Electron / web users keep their
 * previously-saved volume.
 */
export const useAndroidForceFullVolume = () => {
    const { setVolume } = usePlayerActions();

    useEffect(() => {
        let cancelled = false;

        const apply = async () => {
            try {
                if (!(await isNative())) return;
                if (cancelled) return;
                const { Capacitor } = await importCapacitorCore();
                if (Capacitor.getPlatform() !== 'android') return;
                if (cancelled) return;
                setVolume(100);
            } catch {
                // ignore
            }
        };

        void apply();

        return () => {
            cancelled = true;
        };
        // setVolume identity from zustand is stable across renders.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
};

/**
 * Wake lock during playback: hold the screen on while audio is PLAYING,
 * release otherwise. Uses the @capacitor-community/keep-awake plugin.
 *
 * Also pauses the wake lock when the app goes to the background — holding
 * keep-awake while paused (no UI visible) is a battery footgun on devices
 * that don't auto-revoke wake locks for paused apps. On resume we re-arm
 * if playback is still active.
 */
/**
 * Hold the screen-on KeepAwake lock while `active` is true (release otherwise
 * and on unmount). The blocking first-sync gate uses this so a long first sync
 * isn't frozen by Android Doze when the screen times out: a PARTIAL_WAKE_LOCK
 * keeps the CPU on but Chromium still throttles/suspends WebView JS (and thus
 * the sweep) when the Activity isn't visible — keeping the screen on is what
 * actually keeps the JS running. Foreground-only by nature, so background
 * resyncs are unaffected. KeepAwake is a global (non-ref-counted) toggle, but
 * the gate blocks playback, so it never contends with the player's lock.
 */
export const useKeepAwakeWhile = (active: boolean) => {
    useEffect(() => {
        const set = async (on: boolean) => {
            try {
                if (!(await isNative())) return;
                const { KeepAwake } = await import('@capacitor-community/keep-awake');
                if (on) await KeepAwake.keepAwake();
                else await KeepAwake.allowSleep();
            } catch (error) {
                console.warn('[android] sync keep-awake transition failed:', error);
            }
        };
        void set(active);
        return () => {
            void set(false);
        };
    }, [active]);
};

export const useAndroidKeepAwake = () => {
    const status = usePlayerStatus();

    useEffect(() => {
        let cancelled = false;

        const apply = async () => {
            try {
                if (!(await isNative())) return;
                if (cancelled) return;
                const { KeepAwake } = await import('@capacitor-community/keep-awake');
                if (cancelled) return;

                if (status === PlayerStatus.PLAYING) {
                    await KeepAwake.keepAwake();
                } else {
                    await KeepAwake.allowSleep();
                }
            } catch (error) {
                console.warn('[android] keep-awake transition failed:', error);
            }
        };

        void apply();

        return () => {
            cancelled = true;
        };
    }, [status]);

    // Background / foreground lifecycle. We always release the wake lock
    // on background (no screen to keep awake when we're hidden) and
    // re-acquire on foreground if the player is still playing — Android
    // continues audio playback via the foreground service; only the
    // screen-on hint needs to follow the WebView's visibility.
    useEffect(() => {
        let cancelled = false;
        let resumeHandle: null | { remove: () => Promise<void> } = null;

        const register = async () => {
            try {
                if (!(await isNative())) return;
                if (cancelled) return;
                const { App: CapApp } = await import('@capacitor/app');
                const { KeepAwake } = await import('@capacitor-community/keep-awake');
                if (cancelled) return;
                const handle = await CapApp.addListener('appStateChange', async ({ isActive }) => {
                    try {
                        if (!isActive) {
                            await KeepAwake.allowSleep();
                            return;
                        }
                        // Resumed — re-acquire the lock if playback is
                        // still going. Reading status via a stale closure
                        // here would be wrong, so pull from the live
                        // store synchronously.
                        const { usePlayerStore } = await import('/@/renderer/store');
                        const live = usePlayerStore.getState();
                        if (live.player.status === PlayerStatus.PLAYING) {
                            await KeepAwake.keepAwake();
                        }
                    } catch (error) {
                        console.warn('[android] keep-awake lifecycle transition failed:', error);
                    }
                });
                if (cancelled) {
                    void handle.remove();
                    return;
                }
                resumeHandle = handle;
            } catch (error) {
                console.warn('[android] keep-awake lifecycle listener failed:', error);
            }
        };

        void register();

        return () => {
            cancelled = true;
            if (resumeHandle) void resumeHandle.remove();
        };
    }, []);

    useEffect(() => {
        return () => {
            void (async () => {
                try {
                    if (!(await isNative())) return;
                    const { KeepAwake } = await import('@capacitor-community/keep-awake');
                    await KeepAwake.allowSleep();
                } catch {
                    // intentionally swallow: cleanup best-effort.
                }
            })();
        };
    }, []);
};
