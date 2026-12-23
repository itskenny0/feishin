import { openContextModal } from '@mantine/modals';
import isElectron from 'is-electron';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

import { ScanStatusWatcher } from '/@/renderer/features/shared/hooks/use-scan-status';
import { MOBILE_SHELL_QUERY, useIsMobileShell } from '/@/renderer/hooks/use-breakpoint';
import { useGarbageCollection } from '/@/renderer/hooks/use-garbage-collection';
import { HotkeyItem, useHotkeys } from '/@/renderer/hooks/use-hotkeys';
import { useIsMobile } from '/@/renderer/hooks/use-is-mobile';
import { MobileLayout } from '/@/renderer/layouts/mobile-layout/mobile-layout';
import { perfMarkNav } from '/@/renderer/lib/perf-log';
import { AppRoute } from '/@/renderer/router/routes';
import {
    useCommandPaletteState,
    useLayoutHotkeyBindings,
    useSettingsStore,
    useSettingsStoreActions,
    useZoomFactor,
} from '/@/renderer/store';
import { lazyPreloadable } from '/@/renderer/utils/lazy-preloadable';
import { preloadWhenIdle } from '/@/renderer/utils/preload-when-idle';
import { PlayerType } from '/@/shared/types/types';

// MPV and DLNA need the desktop app; the web and jukebox players also work in a browser
const WEB_PLAYBACK_TYPES = [PlayerType.WEB, PlayerType.JUKEBOX];

if (!isElectron() && !WEB_PLAYBACK_TYPES.includes(useSettingsStore.getState().playback.type)) {
    useSettingsStore.getState().actions.setSettings({
        playback: {
            type: PlayerType.WEB,
        },
    });
}

// Phones never render the desktop shell. The much smaller mobile shell stays in
// the startup chunk so that a phone's first render needs no further download.
const { Component: DefaultLayout, preload: preloadDefaultLayout } = lazyPreloadable(() =>
    import('/@/renderer/layouts/default-layout').then((m) => ({ default: m.DefaultLayout })),
);

/** Load the shell useIsMobileShell() is going to pick. */
export const preloadLayout = async () => {
    const isMobileShell =
        window.matchMedia(MOBILE_SHELL_QUERY).matches ||
        useSettingsStore.getState().general.mobileShellForce;

    if (!isMobileShell) await preloadDefaultLayout();
};

// Mounted on first open and preloaded on the desktop shell once the app is idle.
const loadCommandPalette = () => import('/@/renderer/features/search/components/command-palette');
const CommandPalette = lazy(() =>
    loadCommandPalette().then((m) => ({ default: m.CommandPalette })),
);

const loadSettings = () => import('/@/renderer/features/settings/components/settings-content');

interface ResponsiveLayoutProps {
    shell?: boolean;
}

const ResponsiveLayoutBase = ({ shell }: ResponsiveLayoutProps) => {
    const isMobile = useIsMobile();
    const { pathname, state } = useLocation();

    // Marked during render, not in an effect: the page's mount effect, which
    // logs the time since this mark, runs before any effect up here. Repeated
    // renders of the same navigation are ignored.
    perfMarkNav(pathname, state?.navigationId);

    if (isMobile) {
        return <MobileLayout shell={shell} />;
    }

    return (
        <Suspense fallback={null}>
            <DefaultLayout shell={shell} />
        </Suspense>
    );
};

export const ResponsiveLayout = ({ shell }: ResponsiveLayoutProps) => {
    return (
        <>
            <ResponsiveLayoutBase shell={shell} />
            <LayoutHotkeys />
            <GarbageCollection />
            <ScanStatusWatcher />
        </>
    );
};

const localSettings = isElectron() ? window.api.localSettings : null;

const LayoutHotkeys = () => {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const zoomFactor = useZoomFactor();
    const { setSettings } = useSettingsStoreActions();
    const bindings = useLayoutHotkeyBindings();
    const { close, open, opened, toggle } = useCommandPaletteState();

    // The mobile shell has no palette overlay, only the /command page. Every
    // opener (hotkey, app menu, native menu) ends up here, and resetting
    // `opened` also keeps it from disabling the other hotkeys.
    const isMobileShell = useIsMobileShell();
    useEffect(() => {
        if (!opened || !isMobileShell) return;
        close();
        navigate(AppRoute.COMMAND);
    }, [close, isMobileShell, navigate, opened]);

    const handlers = useMemo(
        () => ({
            close,
            open,
            toggle,
        }),
        [close, open, toggle],
    );

    const updateZoom = useCallback(
        (increase: number) => {
            const newVal = zoomFactor + increase;
            if (newVal > 300 || newVal < 50 || !localSettings) return;

            setSettings({
                general: {
                    zoomFactor: newVal,
                },
            });
            localSettings?.setZoomFactor(newVal);
        },
        [setSettings, zoomFactor],
    );

    useEffect(() => {
        if (localSettings) {
            localSettings?.setZoomFactor(zoomFactor);
        }
    }, [zoomFactor]);

    const openShortcutsHelp = useCallback(() => {
        openContextModal({
            innerProps: {},
            modal: 'shortcutsHelp',
            size: 'md',
            title: t('shortcuts.title', { defaultValue: 'Keyboard shortcuts' }),
        });
    }, [t]);

    const hotkeys = useMemo<HotkeyItem[]>(
        () => [
            [bindings.globalSearch.hotkey, open],
            [bindings.browserBack.hotkey, () => navigate(-1)],
            [bindings.browserForward.hotkey, () => navigate(1)],
            [bindings.navigateHome.hotkey, () => navigate(AppRoute.HOME)],
            // "?" key opens a help overlay listing every bound shortcut.
            // Uses physical-key matching so it works regardless of layout:
            // shift+slash on QWERTY produces "?", but the parser keys off
            // the physical Slash code so non-US keyboards still work.
            ['shift+slash', openShortcutsHelp, { preventDefault: true, usePhysicalKeys: true }],
            ...(localSettings
                ? ([
                      [bindings.zoomIn.hotkey, () => updateZoom(5)],
                      [bindings.zoomOut.hotkey, () => updateZoom(-5)],
                  ] as HotkeyItem[])
                : []),
        ],
        [bindings, navigate, open, openShortcutsHelp, updateZoom],
    );

    const modalProps = useMemo(
        () => ({
            handlers,
            opened,
        }),
        [handlers, opened],
    );

    useHotkeys(hotkeys);

    // Keep the palette mounted after the first open: the close animation and the
    // page the user was on need it. The mobile shell has its own /command route.
    const [hasOpened, setHasOpened] = useState(opened);
    if (opened && !hasOpened) setHasOpened(true);

    useEffect(
        () => preloadWhenIdle(isMobileShell ? [loadSettings] : [loadCommandPalette, loadSettings]),
        [isMobileShell],
    );

    if (!hasOpened || isMobileShell) return null;

    return (
        <Suspense fallback={null}>
            <CommandPalette modalProps={modalProps} />
        </Suspense>
    );
};

const GarbageCollection = () => {
    useGarbageCollection();
    return null;
};
