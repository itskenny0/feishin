/* eslint-disable perfectionist/sort-imports */
import { Capacitor } from '@capacitor/core';
import { type CSSVariablesResolver, MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import 'overlayscrollbars/overlayscrollbars.css';
import '/styles/overlayscrollbars.css';
import '/styles/touch-overrides.css';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import isElectron from 'is-electron';
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react';

import i18n, { loadLanguage } from '/@/i18n/i18n';
import { StorageFirstStartModalHost, useCacheLifecycle } from '/@/renderer/cache';
import { useSyncNotification } from '/@/renderer/cache/sync-gate/use-sync-notification';
import { WebAudioContext } from '/@/renderer/features/player/context/webaudio-context';
import { useDocumentTitle } from '/@/renderer/features/shared/hooks/use-document-title';
import {
    useAndroidBackButton,
    useAndroidForceFullVolume,
    useAndroidKeepAwake,
    useAndroidStatusBar,
} from '/@/renderer/hooks/use-android-native';
import { useIsMobileShell } from '/@/renderer/hooks/use-breakpoint';
import { useIosStatusBar } from '/@/renderer/hooks/use-ios-native';
import { useCheckForUpdates } from '/@/renderer/hooks/use-check-for-updates';
import { useFullscreenAutoOpen } from '/@/renderer/hooks/use-fullscreen-auto-open';
import { useFullscreenToggle } from '/@/renderer/hooks/use-fullscreen-toggle';
import { useGithubReleasesUpdater } from '/@/renderer/hooks/use-github-releases-updater';
import { useNativeMenuSync } from '/@/renderer/hooks/use-native-menu-sync';
import { useSyncSettingsToMain } from '/@/renderer/hooks/use-sync-settings-to-main';
import { perfLog, perfNow } from '/@/renderer/lib/perf-log';
import { AppRouter } from '/@/renderer/router/app-router';
import {
    useCssSettings,
    useHotkeySettings,
    useLanguage,
    useSettingsStoreActions,
} from '/@/renderer/store';
import { initCustomThemes } from '/@/renderer/store/custom-themes.store';
import { useAppTheme } from '/@/renderer/themes/use-app-theme';
import { markConsoleCaptureMounted } from '/@/renderer/utils/console-capture';
import { sanitizeCss } from '/@/renderer/utils/sanitize';
import { WebAudio } from '/@/shared/types/types';
import '/@/shared/styles/global.css';
import { PlayerProvider } from '/@/renderer/features/player/context/player-context';
import { AudioPlayers } from '/@/renderer/features/player/components/audio-players';

// c="dimmed" text should use the theme's muted colour, not Mantine's gray.
const mutedDimmedResolver: CSSVariablesResolver = () => ({
    dark: { '--mantine-color-dimmed': 'var(--theme-colors-foreground-muted)' },
    light: { '--mantine-color-dimmed': 'var(--theme-colors-foreground-muted)' },
    variables: {},
});

const UpdateAvailableDialog = lazy(() =>
    import('./update-available-dialog').then((module) => ({
        default: module.UpdateAvailableDialog,
    })),
);

const ipc = isElectron() ? window.api.ipc : null;
const utils = isElectron() ? window.api.utils : null;

export const App = () => {
    // Custom themes must be loaded (and registered into the shared theme
    // registry) before the first render of ThemedApp, otherwise a user whose
    // selected theme is a custom one would flash the default theme first.
    const [customThemesReady, setCustomThemesReady] = useState(!isElectron());

    useEffect(() => {
        if (!isElectron()) return;

        initCustomThemes()
            .catch((error) => console.error('Failed to load custom themes', error))
            .finally(() => setCustomThemesReady(true));
    }, []);

    if (!customThemesReady) {
        return null;
    }

    return <ThemedApp />;
};

const ThemedApp = () => {
    const { mode, theme } = useAppTheme();

    return (
        <MantineProvider
            cssVariablesResolver={mutedDimmedResolver}
            forceColorScheme={mode}
            theme={theme}
        >
            <AppShell />
        </MantineProvider>
    );
};

const AppShell = memo(function AppShell() {
    const [webAudio, setWebAudio] = useState<WebAudio>();

    // First render of the AppShell means React has flushed past createRoot —
    // flip the console-capture out of `[boot]` mode so subsequent log
    // entries are tagged at steady-state. Cheap, idempotent, runs once.
    useEffect(() => {
        document.getElementById('boot-indicator')?.remove();
        markConsoleCaptureMounted();
        // Perf: AppShell's first commit = React has flushed past createRoot.
        // `perfNow()` is relative to navigation start, so this is the cold
        // boot-to-interactive time.
        perfLog('boot:app-mount', { ms: Math.round(perfNow()) });

        // The native launch splash stays up until told otherwise. Not deferred
        // to an animation frame: Android draws none while the splash is up.
        if (Capacitor.isNativePlatform()) {
            import('@capacitor/splash-screen')
                .then(({ SplashScreen }) => SplashScreen.hide())
                .catch((error) => console.warn('[boot] failed to hide the splash screen', error));
        }
    }, []);

    const webAudioProvider = useMemo(() => {
        return { setWebAudio, webAudio };
    }, [webAudio]);

    // Bottom margin on bottom-centered toasts needs to clear whatever
    // chrome sits at the bottom of the viewport:
    //  - desktop shell: just the playerbar (90px)
    //  - mobile shell:  playerbar (90px) + tab bar (56px) + safe-area
    // On the mobile shell, toasts live at the TOP of the viewport (below the
    // status bar / notch via safe-area-inset-top): the bottom is owned by the
    // playerbar + tab bar, and bottom toasts overlaid those vital controls.
    // Desktop keeps bottom-center, padded above the playerbar (plus
    // safe-area-inset-bottom for the gesture pill on Capacitor).
    const isMobileShell = useIsMobileShell();
    const notificationStyles = useMemo(
        () =>
            isMobileShell
                ? {
                      root: {
                          marginTop: 'calc(env(safe-area-inset-top, 0px) + 12px)',
                      },
                  }
                : {
                      root: {
                          marginBottom: 'calc(90px + env(safe-area-inset-bottom, 0px))',
                      },
                  },
        [isMobileShell],
    );

    return (
        <>
            <AppEffects />
            <StorageFirstStartModalHost />
            <Notifications
                containerWidth="300px"
                position={isMobileShell ? 'top-center' : 'bottom-center'}
                styles={notificationStyles}
                zIndex={50000}
            />
            <WebAudioContext.Provider value={webAudioProvider}>
                <PlayerProvider>
                    <AudioPlayers />
                    <AppRouter />
                </PlayerProvider>
            </WebAudioContext.Provider>
            <Suspense fallback={null}>
                <UpdateAvailableDialog />
            </Suspense>
        </>
    );
});

// Effects split into two tiers. The critical tier mounts synchronously on
// first paint because it affects first-paint correctness: language (avoids a
// flash of the wrong locale), document title, input-focus tracking, and the
// cache lifecycle. Everything else is deferred until after the browser has
// painted the first frame, since none of it influences what the user sees on
// the initial render and several of these effects do synchronous DOM work
// (custom CSS injection), IPC chatter (global shortcuts, native menu sync,
// settings sync), or network polling (update checks) that we'd rather not
// run while React is still flushing the first commit.
const AppEffects = () => (
    <>
        <LanguageEffect />
        <DocumentTitleEffect />
        <CacheLifecycleEffect />
        <SyncNotificationEffect />
        <FullscreenToggleEffect />
        <FullscreenAutoOpenEffect />
        <InputFocusEffect />
        <DeferredAppEffects />
    </>
);

// Mounts its children only after the first paint has flushed (double-rAF:
// the first rAF fires before paint, the second after). Until then it renders
// nothing, keeping the deferred effects off the cold-start critical path.
const DeferredAppEffects = () => {
    const [ready, setReady] = useState(false);

    useEffect(() => {
        let raf2 = 0;
        const raf1 = requestAnimationFrame(() => {
            raf2 = requestAnimationFrame(() => {
                console.info('[startup] first paint flushed: mounting deferred app effects');
                setReady(true);
            });
        });

        return () => {
            cancelAnimationFrame(raf1);
            if (raf2) cancelAnimationFrame(raf2);
        };
    }, []);

    if (!ready) return null;

    return (
        <>
            <SyncSettingsEffect />
            <UpdateCheckEffect />
            <CustomCssFileEffect />
            <CssSettingsEffect />
            <GlobalShortcutsEffect />
            <NativeMenuSyncEffect />
            <AndroidNativeEffect />
            <IosNativeEffect />
        </>
    );
};

const CacheLifecycleEffect = () => {
    useCacheLifecycle();

    return null;
};

const SyncNotificationEffect = () => {
    useSyncNotification();

    return null;
};

const AndroidNativeEffect = () => {
    useAndroidStatusBar();
    useAndroidBackButton();
    useAndroidKeepAwake();
    useAndroidForceFullVolume();

    return null;
};

const IosNativeEffect = () => {
    useIosStatusBar();

    return null;
};

const DocumentTitleEffect = () => {
    useDocumentTitle();

    return null;
};

const SyncSettingsEffect = () => {
    useSyncSettingsToMain();

    return null;
};

const UpdateCheckEffect = () => {
    // Electron path — points at the fork's release feed.
    useCheckForUpdates();
    // Web + Capacitor Android path — polls GitHub releases directly and
    // surfaces a toast when a newer build is published. No-ops in Electron.
    useGithubReleasesUpdater();

    return null;
};

const CssSettingsEffect = () => {
    const { content, enabled } = useCssSettings();
    const cssRef = useRef<HTMLStyleElement | null>(null);

    useEffect(() => {
        if (!enabled || !content) {
            if (cssRef.current) {
                cssRef.current.textContent = '';
            }

            return;
        }

        // Yes, CSS is sanitized here as well. Prevent a user from changing the
        // localStorage to bypass sanitizing.
        const sanitized = sanitizeCss(content);
        if (!cssRef.current) {
            cssRef.current = document.createElement('style');
            document.body.appendChild(cssRef.current);
        }

        cssRef.current.textContent = sanitized;

        return () => {
            if (cssRef.current) {
                cssRef.current.textContent = '';
            }
        };
    }, [content, enabled]);

    return null;
};

const CustomCssFileEffect = () => {
    const { setSettings } = useSettingsStoreActions();
    const { content } = useCssSettings();
    const latestContentRef = useRef(content);

    useEffect(() => {
        latestContentRef.current = content;
    }, [content]);

    useEffect(() => {
        if (!isElectron() || !utils) return;

        let disposed = false;

        const applyContent = (rawContent: string | undefined) => {
            const sanitized = sanitizeCss(`<style>${rawContent ?? ''}`);
            if (sanitized !== latestContentRef.current) {
                setSettings({
                    css: {
                        content: sanitized,
                    },
                });
            }
        };

        const loadCustomCss = async () => {
            try {
                const result = await utils.getCustomCss();

                if (disposed || !result) return;

                if (!result.exists && latestContentRef.current) {
                    await utils.saveCustomCss(latestContentRef.current);
                    return;
                }

                applyContent(result.content);
            } catch (error) {
                console.error('Failed to load custom css', error);
            }
        };

        const handleCustomCssUpdated = (data: { content?: string; exists?: boolean }) => {
            if (disposed) return;
            if (data?.exists === false) {
                applyContent('');
                return;
            }

            applyContent(data?.content);
        };

        const removeCustomCssUpdatedListener =
            utils.customCssUpdatedListener(handleCustomCssUpdated);
        loadCustomCss();

        return () => {
            disposed = true;
            removeCustomCssUpdatedListener();
        };
    }, [setSettings]);

    return null;
};

const GlobalShortcutsEffect = () => {
    const { bindings } = useHotkeySettings();

    useEffect(() => {
        if (isElectron()) {
            ipc?.send('set-global-shortcuts', bindings);
        }
    }, [bindings]);

    return null;
};

const LanguageEffect = () => {
    const language = useLanguage();

    useEffect(() => {
        if (!language) return undefined;
        // Switching quickly (A -> B) must not let A's slower chunk load land last.
        let cancelled = false;
        // Lazily fetch the locale chunk (no-op for English / already
        // loaded) before switching so the bundle is registered first.
        loadLanguage(language)
            .then(() => {
                if (!cancelled) i18n.changeLanguage(language);
            })
            .catch((err) => console.error('[i18n] failed to switch language', err));
        return () => {
            cancelled = true;
        };
    }, [language]);

    return null;
};

const NativeMenuSyncEffect = () => {
    useNativeMenuSync();

    return null;
};

const FullscreenToggleEffect = () => {
    useFullscreenToggle();

    return null;
};

const FullscreenAutoOpenEffect = () => {
    useFullscreenAutoOpen();

    return null;
};

const InputFocusEffect = () => {
    useEffect(() => {
        if (!isElectron()) return;

        const handleFocusIn = (e: FocusEvent) => {
            const target = e.target as Element | null;
            if (
                target instanceof HTMLInputElement ||
                target instanceof HTMLTextAreaElement ||
                (target instanceof HTMLElement && target.isContentEditable)
            ) {
                window.api?.utils?.setInputFocused?.(true);
            }
        };

        const handleFocusOut = (e: FocusEvent) => {
            const related = e.relatedTarget as Element | null;
            if (
                related instanceof HTMLInputElement ||
                related instanceof HTMLTextAreaElement ||
                (related instanceof HTMLElement && related.isContentEditable)
            ) {
                return;
            }
            window.api?.utils?.setInputFocused?.(false);
        };

        document.addEventListener('focusin', handleFocusIn);
        document.addEventListener('focusout', handleFocusOut);

        return () => {
            document.removeEventListener('focusin', handleFocusIn);
            document.removeEventListener('focusout', handleFocusOut);
        };
    }, []);

    return null;
};
