import isElectron from 'is-electron';
import debounce from 'lodash/debounce';
import { ChangeEvent, KeyboardEvent, memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './hotkeys-manager-settings.module.css';

import { SettingsOptions } from '/@/renderer/features/settings/components/settings-option';
import {
    SettingOption,
    SettingsSection,
} from '/@/renderer/features/settings/components/settings-section';
import { useSettingSearchStore } from '/@/renderer/features/settings/store/search.store';
import { BindingActions, useHotkeySettings, useSettingsStoreActions } from '/@/renderer/store';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Checkbox } from '/@/shared/components/checkbox/checkbox';
import { Icon } from '/@/shared/components/icon/icon';
import { Table } from '/@/shared/components/table/table';
import { TextInput } from '/@/shared/components/text-input/text-input';
import {
    formatHotkeyForDisplay,
    keyboardCodeToHotkeyKey,
    MODIFIER_KEY_CODES,
} from '/@/shared/utils/keyboard-code-to-hotkey';

const ipc = isElectron() ? window.api.ipc : null;

// The setting.hotkey translation context of each binding
const BINDINGS_MAP: Record<BindingActions, string> = {
    browserBack: 'browserBack',
    browserForward: 'browserForward',
    favoriteCurrentAdd: 'favoriteCurrentSong',
    favoriteCurrentRemove: 'unfavoriteCurrentSong',
    favoriteCurrentToggle: 'toggleCurrentSongFavorite',
    favoritePreviousAdd: 'favoritePreviousSong',
    favoritePreviousRemove: 'unfavoritePreviousSong',
    favoritePreviousToggle: 'togglePreviousSongFavorite',
    globalSearch: 'globalSearch',
    listNavigateToPage: 'listNavigateToPage',
    listPlayDefault: 'listPlayDefault',
    listPlayLast: 'listPlayLast',
    listPlayNext: 'listPlayNext',
    listPlayNow: 'listPlayNow',
    listShowPlayingSong: 'listShowPlayingSong',
    localSearch: 'localSearch',
    navigateHome: 'navigateHome',
    next: 'playbackNext',
    nextAlbum: 'playbackNextAlbum',
    pause: 'playbackPause',
    play: 'playbackPlay',
    playPause: 'playbackPlayPause',
    previous: 'playbackPrevious',
    previousAlbum: 'playbackPreviousAlbum',
    rate0: 'rate0',
    rate1: 'rate1',
    rate2: 'rate2',
    rate3: 'rate3',
    rate4: 'rate4',
    rate5: 'rate5',
    skipBackward: 'skipBackward',
    skipForward: 'skipForward',
    stop: 'playbackStop',
    toggleFullscreenPlayer: 'toggleFullScreenPlayer',
    toggleQueue: 'toggleQueue',
    toggleRepeat: 'toggleRepeat',
    toggleShuffle: 'toggleShuffle',
    volumeDown: 'volumeDown',
    volumeMute: 'volumeMute',
    volumeUp: 'volumeUp',
    zoomIn: 'zoomIn',
    zoomOut: 'zoomOut',
};

// Bindings main can register as OS-wide shortcuts (HOTKEY_CHANNELS in
// src/main/index.ts). The persisted allowGlobal flag also marks favorite,
// rating and zoom bindings, which have no global handler, so it isn't used.
const GLOBAL_CAPABLE = new Set<BindingActions>([
    BindingActions.MUTE,
    BindingActions.NEXT,
    BindingActions.NEXT_ALBUM,
    BindingActions.PAUSE,
    BindingActions.PLAY,
    BindingActions.PLAY_PAUSE,
    BindingActions.PREVIOUS,
    BindingActions.PREVIOUS_ALBUM,
    BindingActions.SHUFFLE,
    BindingActions.SKIP_BACKWARD,
    BindingActions.SKIP_FORWARD,
    BindingActions.STOP,
    BindingActions.TOGGLE_REPEAT,
    BindingActions.VOLUME_DOWN,
    BindingActions.VOLUME_UP,
]);

export const HotkeyManagerSettings = memo(() => {
    const { t } = useTranslation();
    const { bindings } = useHotkeySettings();
    const { setSettings } = useSettingsStoreActions();
    const [selected, setSelected] = useState<BindingActions | null>(null);
    const { search: keyword } = useSettingSearchStore();

    const debouncedSetHotkey = debounce(
        (binding: BindingActions, e: KeyboardEvent<HTMLInputElement>) => {
            const keys: string[] = [];
            if (e.ctrlKey) keys.push('mod');
            if (e.altKey) keys.push('alt');
            if (e.shiftKey) keys.push('shift');
            if (e.metaKey) keys.push('meta');

            if (!MODIFIER_KEY_CODES.has(e.code) && e.code !== 'Escape') {
                const hotkeyKey = keyboardCodeToHotkeyKey(e.code);
                if (hotkeyKey) {
                    keys.push(hotkeyKey);
                }
            }

            const bindingString = keys.join('+');

            const updatedBindings = {
                ...bindings,
                [binding]: { ...bindings[binding], hotkey: bindingString },
            };

            setSettings({
                hotkeys: {
                    bindings: updatedBindings,
                },
            });

            ipc?.send('set-global-shortcuts', updatedBindings);
        },
        20,
    );

    const handleSetHotkey = useCallback(
        (binding: BindingActions, e: KeyboardEvent<HTMLInputElement>) => {
            // Plain Tab still leaves the field, or keyboard users would be stuck
            if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) return;
            // Must happen during the event, or the browser default still fires
            e.preventDefault();
            debouncedSetHotkey(binding, e);
        },
        [debouncedSetHotkey],
    );

    const handleSetGlobalHotkey = useCallback(
        (binding: BindingActions, e: ChangeEvent<HTMLInputElement>) => {
            const updatedBindings = {
                ...bindings,
                [binding]: { ...bindings[binding], isGlobal: e.currentTarget.checked },
            };

            setSettings({
                hotkeys: {
                    bindings: updatedBindings,
                },
            });

            ipc?.send('set-global-shortcuts', updatedBindings);
        },
        [bindings, setSettings],
    );

    const handleClearHotkey = useCallback(
        (binding: BindingActions) => {
            const updatedBindings = {
                ...bindings,
                [binding]: { ...bindings[binding], hotkey: '', isGlobal: false },
            };

            setSettings({
                hotkeys: {
                    bindings: updatedBindings,
                },
            });

            ipc?.send('set-global-shortcuts', updatedBindings);
        },
        [bindings, setSettings],
    );

    const duplicateHotkeyMap = useMemo(() => {
        const countPerHotkey = Object.values(bindings).reduce(
            (acc, key) => {
                const hotkey = key.hotkey;
                if (!hotkey) return acc;

                if (acc[hotkey]) {
                    acc[hotkey] += 1;
                } else {
                    acc[hotkey] = 1;
                }

                return acc;
            },
            {} as Record<string, number>,
        );

        const duplicateKeys = Object.keys(countPerHotkey).filter((key) => countPerHotkey[key] > 1);

        return duplicateKeys;
    }, [bindings]);

    const filteredBindings = useMemo(() => {
        const base = Object.keys(bindings);

        if (keyword === '') {
            return base.filter((binding) => BINDINGS_MAP[binding as keyof typeof BINDINGS_MAP]);
        }

        return base.filter((binding) => {
            const context = BINDINGS_MAP[binding as keyof typeof BINDINGS_MAP];
            if (!context) return false;

            return t('setting.hotkey', { context }).toLocaleLowerCase().includes(keyword);
        });
    }, [bindings, keyword, t]);

    // A stale isGlobal on a binding main can't run globally stays visible so
    // it can be unchecked (in-app handlers skip bindings marked global).
    const offersGlobal = (binding: BindingActions) =>
        GLOBAL_CAPABLE.has(binding) || bindings[binding].isGlobal;

    const options: SettingOption[] = [];

    return (
        <SettingsSection
            extra={
                <>
                    <SettingsOptions
                        control={<></>}
                        description={t('setting.applicationHotkeys', {
                            context: 'description',
                        })}
                        title={t('setting.applicationHotkeys')}
                    />
                    <div className={styles.container}>
                        <Table withColumnBorders withRowBorders>
                            <Table.Tbody>
                                {filteredBindings.map((binding) => (
                                    <Table.Tr key={`hotkey-${binding}`}>
                                        <Table.Td style={{ userSelect: 'none' }}>
                                            {t('setting.hotkey', {
                                                context:
                                                    BINDINGS_MAP[
                                                        binding as keyof typeof BINDINGS_MAP
                                                    ],
                                            })}
                                        </Table.Td>
                                        <Table.Td>
                                            <TextInput
                                                id={`hotkey-${binding}`}
                                                leftSection={<Icon icon="keyboard" />}
                                                onBlur={() => setSelected(null)}
                                                onChange={() => {}}
                                                onKeyDownCapture={(e) => {
                                                    if (selected !== (binding as BindingActions))
                                                        return;
                                                    handleSetHotkey(binding as BindingActions, e);
                                                }}
                                                readOnly
                                                rightSection={
                                                    <ActionIcon
                                                        aria-label={t('common.edit')}
                                                        icon="edit"
                                                        onClick={() => {
                                                            setSelected(binding as BindingActions);
                                                            document
                                                                .getElementById(`hotkey-${binding}`)
                                                                ?.focus();
                                                        }}
                                                        tooltip={{
                                                            label: t('common.edit'),
                                                            openDelay: 400,
                                                        }}
                                                        variant="transparent"
                                                    />
                                                }
                                                style={{
                                                    opacity:
                                                        selected === (binding as BindingActions)
                                                            ? 0.8
                                                            : 1,
                                                    outline: duplicateHotkeyMap.includes(
                                                        bindings[
                                                            binding as keyof typeof BINDINGS_MAP
                                                        ].hotkey!,
                                                    )
                                                        ? '1px dashed red'
                                                        : undefined,
                                                }}
                                                value={formatHotkeyForDisplay(
                                                    bindings[binding as keyof typeof BINDINGS_MAP]
                                                        .hotkey ?? '',
                                                )}
                                            />
                                        </Table.Td>
                                        {isElectron() && (
                                            <Table.Td>
                                                <Checkbox
                                                    checked={
                                                        bindings[
                                                            binding as keyof typeof BINDINGS_MAP
                                                        ].isGlobal
                                                    }
                                                    disabled={
                                                        !offersGlobal(binding as BindingActions) ||
                                                        bindings[
                                                            binding as keyof typeof BINDINGS_MAP
                                                        ].hotkey === ''
                                                    }
                                                    onChange={(e) =>
                                                        handleSetGlobalHotkey(
                                                            binding as BindingActions,
                                                            e,
                                                        )
                                                    }
                                                    size="md"
                                                    style={{
                                                        opacity: offersGlobal(
                                                            binding as BindingActions,
                                                        )
                                                            ? 1
                                                            : 0,
                                                    }}
                                                />
                                            </Table.Td>
                                        )}
                                        {bindings[binding as keyof typeof BINDINGS_MAP].hotkey && (
                                            <Table.Td>
                                                <ActionIcon
                                                    aria-label={t('common.clear')}
                                                    icon="x"
                                                    iconProps={{
                                                        color: 'error',
                                                    }}
                                                    onClick={() =>
                                                        handleClearHotkey(binding as BindingActions)
                                                    }
                                                    tooltip={{
                                                        label: t('common.clear'),
                                                        openDelay: 400,
                                                    }}
                                                    variant="transparent"
                                                />
                                            </Table.Td>
                                        )}
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    </div>
                </>
            }
            options={options}
        />
    );
});
