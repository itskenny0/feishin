import { type CSSVariablesResolver, MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';

import '/@/shared/styles/global.css';
import '/@/remote/remote-reset.css';

import { useEffect } from 'react';
import { HashRouter } from 'react-router';

import { Shell } from '/@/remote/components/shell';
import { useRemoteTheme } from '/@/remote/hooks/use-remote-theme';
import { useAccentColor, useIsDark, useReconnect } from '/@/remote/store';
import { AppTheme } from '/@/shared/themes/app-theme-types';

// c="dimmed" text should use the theme's muted colour, not Mantine's gray.
const mutedDimmedResolver: CSSVariablesResolver = () => ({
    dark: { '--mantine-color-dimmed': 'var(--theme-colors-foreground-muted)' },
    light: { '--mantine-color-dimmed': 'var(--theme-colors-foreground-muted)' },
    variables: {},
});

export const App = () => {
    const isDark = useIsDark();
    const reconnect = useReconnect();
    const accentColor = useAccentColor();

    useEffect(() => {
        reconnect();
    }, [reconnect]);

    const { mode, theme } = useRemoteTheme(isDark ? AppTheme.DEFAULT_DARK : AppTheme.DEFAULT_LIGHT);

    // Overrides the primary color useRemoteTheme() just set from the static
    // Default Light/Dark theme file with the desktop's actual accent/shade-
    // derived value (see use-remote-settings-push.tsx) — must run after
    // useRemoteTheme's own effect to win, which it does since this hook is
    // called later in the same component.
    useEffect(() => {
        if (!accentColor) return;
        document.documentElement.style.setProperty(
            '--theme-colors-primary',
            isDark ? accentColor.dark : accentColor.light,
        );
    }, [accentColor, isDark]);

    return (
        // forceColorScheme, not defaultColorScheme — the latter is only
        // read on initial mount (Mantine manages its own color-scheme state
        // afterwards), so toggling isDark via theme-button.tsx correctly
        // updated the --theme-colors-* CSS variables (set directly by
        // useRemoteTheme's own effect) but never actually reached Mantine's
        // internal data-mantine-color-scheme attribute — anything gated on
        // that specifically, like segmented-control.module.css's
        // `@mixin dark`/`@mixin light` active-tab background, stayed stuck
        // on whatever scheme was active the moment the page first loaded.
        <MantineProvider
            cssVariablesResolver={mutedDimmedResolver}
            forceColorScheme={mode}
            theme={theme}
        >
            {/* Without a host every toast.* call is silently dropped. The
                zIndex keeps toasts above the action-sheet Drawer. */}
            <Notifications containerWidth="300px" position="top-center" zIndex={50000} />
            <HashRouter>
                <Shell />
            </HashRouter>
        </MantineProvider>
    );
};
