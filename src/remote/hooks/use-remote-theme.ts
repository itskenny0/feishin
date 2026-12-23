import { generateColors } from '@mantine/colors-generator';
import { useEffect, useMemo } from 'react';

import { createMantineTheme } from '/@/renderer/themes/mantine-theme';
import { getAppTheme } from '/@/shared/themes/app-theme';
import { AppTheme } from '/@/shared/themes/app-theme-types';

// The desktop's default accent and font. The remote only learns the desktop's
// accent from a push (see app.tsx), and going through the renderer's
// useAppTheme would bundle the desktop settings store and locale data.
const DEFAULT_ACCENT = 'rgb(252, 72, 0)';
const FONT_FAMILY =
    'Inter, "Noto Sans JP", "Noto Sans KR", "Noto Sans SC", "Noto Sans Hebrew", sans-serif';

const setStyleSheet = (id: string, css: string) => {
    let element = document.getElementById(id);
    if (!element) {
        element = document.createElement('style');
        element.id = id;
        document.head.appendChild(element);
    }
    element.textContent = css;
};

export const useRemoteTheme = (selectedTheme: AppTheme) => {
    const appTheme = useMemo(() => {
        const properties = getAppTheme(selectedTheme);
        return { ...properties, colors: { ...properties.colors, primary: DEFAULT_ACCENT } };
    }, [selectedTheme]);

    const mode = appTheme.mode ?? 'dark';

    useEffect(() => {
        const root = document.documentElement;
        const shade = appTheme.mantineOverride?.primaryShade;
        const shadeIndex = (typeof shade === 'object' ? shade[mode] : shade) ?? 6;
        const variables = [
            ...Object.entries(appTheme.app ?? {}).map(
                ([key, value]) => `--theme-${key}: ${value};`,
            ),
            ...Object.entries(appTheme.colors).map(
                ([key, value]) => `--theme-colors-${key}: ${value};`,
            ),
        ];

        setStyleSheet('theme-inline-styles', (appTheme.stylesheets ?? []).join('\n'));
        setStyleSheet('theme-variables', `:root {\n${variables.join('\n')}\n}`);
        root.setAttribute('data-theme', selectedTheme);
        root.style.setProperty(
            '--theme-colors-primary',
            generateColors(DEFAULT_ACCENT)[shadeIndex],
        );
        root.style.setProperty('--theme-content-font-family', FONT_FAMILY);
        root.style.setProperty('--theme-image-fit', 'cover');
    }, [appTheme, mode, selectedTheme]);

    const theme = useMemo(() => createMantineTheme(appTheme), [appTheme]);

    return { mode, theme };
};
