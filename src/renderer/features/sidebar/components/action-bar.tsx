import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import styles from './action-bar.module.css';

import { useScanStatus } from '/@/renderer/features/shared/hooks/use-scan-status';
import { AppMenu } from '/@/renderer/features/titlebar/components/app-menu';
import { useIsBigTablet, useIsMobileShell } from '/@/renderer/hooks/use-breakpoint';
import { AppRoute } from '/@/renderer/router/routes';
import { useCommandPalette, useHotkeySettings } from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { DropdownMenu } from '/@/shared/components/dropdown-menu/dropdown-menu';
import { Grid } from '/@/shared/components/grid/grid';
import { Group } from '/@/shared/components/group/group';
import { Icon } from '/@/shared/components/icon/icon';
import { Kbd } from '/@/shared/components/kbd/kbd';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { formatHotkeyForDisplay } from '/@/shared/utils/keyboard-code-to-hotkey';

export const ActionBar = () => {
    const { t } = useTranslation();
    const { open } = useCommandPalette();
    const searchHotkey = useHotkeySettings().bindings.globalSearch?.hotkey;
    const isMobileShell = useIsMobileShell();
    // The sidebar is clamped to 240px here; the hint would clip the placeholder.
    const showHotkeyHint = !useIsBigTablet() && Boolean(searchHotkey);
    const navigate = useNavigate();
    const { isScanning } = useScanStatus();
    // Desktop opens the Mod+K overlay; the mobile shell has no overlay palette —
    // it navigates to the in-shell command palette page at /command.
    const openSearch = isMobileShell ? () => navigate(AppRoute.COMMAND) : open;

    return (
        <div className={styles.container}>
            <Grid
                display="flex"
                gap="sm"
                styles={{
                    inner: {
                        width: '100%',
                    },
                    root: {
                        padding: '0 var(--theme-spacing-md',
                        width: '100%',
                    },
                }}
            >
                <Grid.Col span={7}>
                    <TextInput
                        aria-label={t('common.search')}
                        leftSection={<Icon icon="search" />}
                        onClick={openSearch}
                        // Open the palette on any printable key OR Enter/Space.
                        // (Previously only Enter/Space worked, so a user
                        // typing into the search box saw their first
                        // keystroke vanish.) The first keystroke is still
                        // lost — the palette doesn't accept a seeded query
                        // — but at least the palette opens immediately and
                        // accepts the rest of the typed string.
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ' || e.key.length === 1) {
                                openSearch();
                            }
                        }}
                        placeholder={t('common.search')}
                        radius="xl"
                        readOnly
                        // Permanent hint so users discover the command-
                        // palette shortcut without trawling the settings.
                        // Built from the (rebindable) binding, with the
                        // library's "mod" shown as Ctrl or ⌘.
                        rightSection={
                            showHotkeyHint ? (
                                <Kbd size="xs">{formatHotkeyForDisplay(searchHotkey!)}</Kbd>
                            ) : undefined
                        }
                        rightSectionWidth={showHotkeyHint ? 52 : undefined}
                        size="sm"
                    />
                </Grid.Col>
                <Grid.Col span={5}>
                    <Group gap="xs" grow wrap="nowrap">
                        <DropdownMenu position="bottom-start">
                            <DropdownMenu.Target>
                                <Button
                                    aria-label={t('common.menu')}
                                    className={styles.actionBarButton}
                                    p="0"
                                    radius="xl"
                                >
                                    <Icon
                                        animate={isScanning ? 'spin' : undefined}
                                        icon={isScanning ? 'spinner' : 'menu'}
                                        size="lg"
                                    />
                                </Button>
                            </DropdownMenu.Target>
                            <DropdownMenu.Dropdown>
                                <AppMenu />
                            </DropdownMenu.Dropdown>
                        </DropdownMenu>
                        <NavigateButtons />
                    </Group>
                </Grid.Col>
            </Grid>
        </div>
    );
};

const NavigateButtons = () => {
    const { t } = useTranslation();
    const navigate = useNavigate();

    return (
        <>
            <Button
                aria-label={t('common.back', { defaultValue: 'Back' })}
                className={styles.actionBarButton}
                onClick={() => navigate(-1)}
                p="0"
                radius="xl"
            >
                <Icon icon="arrowLeftS" size="lg" />
            </Button>
            <Button
                aria-label={t('common.forward', { defaultValue: 'Forward' })}
                className={styles.actionBarButton}
                onClick={() => navigate(1)}
                p="0"
                radius="xl"
            >
                <Icon icon="arrowRightS" size="lg" />
            </Button>
        </>
    );
};
