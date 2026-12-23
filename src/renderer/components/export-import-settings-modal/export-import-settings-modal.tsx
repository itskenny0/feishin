import { Capacitor } from '@capacitor/core';
import { t } from 'i18next';
import omit from 'lodash/omit';
import { nanoid } from 'nanoid';
import { useCallback, useState } from 'react';
import { ZodError } from 'zod';

import { DiffVisualiser } from '/@/renderer/components/settings-diff-visualiser/settings-diff-visualiser';
import {
    migrateSettings,
    type SettingsState,
    useSettingsForExport,
    useSettingsStoreActions,
    ValidationSettingsStateSchema,
    VersionedSettings,
} from '/@/renderer/store';
import { Button } from '/@/shared/components/button/button';
import { DragDropZone } from '/@/shared/components/drag-drop-zone/drag-drop-zone';
import { Stack } from '/@/shared/components/stack/stack';
import { Text } from '/@/shared/components/text/text';
import { Textarea } from '/@/shared/components/textarea/textarea';

enum SCREENS {
    FILE_PICKER,
    DIFF_VISUALS,
    IMPORT_COMPLETE,
}

// State that belongs to one install: the identity other devices address it by, where it stores
// its files, and what its cache contains. A settings file must not carry it to another device.
const withoutDeviceState = (settings: SettingsState) =>
    omit(settings, [
        'localCache.android',
        'localCache.firstSyncComplete',
        'localCache.integrity',
        'peerSync.peerId',
    ]) as SettingsState;

export const ExportImportSettingsModal = () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Version needs to be omitted from the settings object
    const { version, ...settings } = useSettingsForExport();
    const { setSettings } = useSettingsStoreActions();

    const [currentScreen, setCurrentScreen] = useState<SCREENS>(SCREENS.FILE_PICKER);
    const [selectedSettingsFile, setSettingsFile] = useState<SettingsState>();
    const [pasteError, setPasteError] = useState<string>();

    const onItemSelected = useCallback((itemContents: string) => {
        const settingsFile = JSON.parse(itemContents) as VersionedSettings;
        // Apply the same migrated settings that validateItemSelected checked
        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Version needs to be omitted from the settings object
        const { version, ...settings } = migrateSettings(
            settingsFile,
            settingsFile?.version || 0,
        ) as VersionedSettings;
        setSettingsFile(withoutDeviceState(settings as SettingsState));
        setCurrentScreen(SCREENS.DIFF_VISUALS);
    }, []);

    const validateItemSelected = useCallback(
        (itemContents: string): { error?: string; isValid: boolean } => {
            try {
                JSON.parse(itemContents);
                // eslint-disable-next-line @typescript-eslint/no-unused-vars -- "err" is not useful and the catch cannot be empty
            } catch (err) {
                return {
                    error: t('setting.exportImportSettings_notValidJSON'),
                    isValid: false,
                };
            }

            const content = JSON.parse(itemContents);

            const migratedSettings = migrateSettings(content, content?.version || 0);
            const validationRes = ValidationSettingsStateSchema.safeParse(migratedSettings);

            if (!validationRes.success) {
                const error = validationRes.error as ZodError;
                const firstError = error.errors.pop();

                const dotPath = firstError?.path.join('.');
                const reason = firstError?.message;

                return {
                    error: t('setting.exportImportSettings_offendingKeyError', {
                        offendingKey: dotPath,
                        reason,
                    }),
                    isValid: false,
                };
            }

            return {
                isValid: true,
            };
        },
        [],
    );

    const onPaste = useCallback(
        (text: string) => {
            if (!text.trim()) return setPasteError(undefined);
            const { error, isValid } = validateItemSelected(text);
            setPasteError(error);
            if (isValid) onItemSelected(text);
        },
        [onItemSelected, validateItemSelected],
    );

    const onImportClick = () => {
        if (selectedSettingsFile) {
            setSettings(selectedSettingsFile);
            // Peer sync does not connect without an id
            if (selectedSettingsFile.peerSync?.enabled && !settings.peerSync?.peerId) {
                setSettings({ peerSync: { peerId: nanoid() } });
            }
            setCurrentScreen(SCREENS.IMPORT_COMPLETE);
        }
    };

    return (
        <>
            {currentScreen === SCREENS.FILE_PICKER ? (
                <Stack>
                    <DragDropZone
                        icon="fileJson"
                        onItemSelected={onItemSelected}
                        validateItem={validateItemSelected}
                    />
                    {Capacitor.isNativePlatform() && (
                        // Export copies to the clipboard on these platforms
                        <Textarea
                            error={pasteError}
                            label={t('setting.exportImportSettings_pasteLabel')}
                            onChange={(e) => onPaste(e.currentTarget.value)}
                            rows={4}
                        />
                    )}
                </Stack>
            ) : null}
            {currentScreen === SCREENS.DIFF_VISUALS ? (
                <Stack>
                    <DiffVisualiser
                        newSettings={selectedSettingsFile!}
                        originalSettings={withoutDeviceState(settings as SettingsState)}
                    />
                    <Text size="sm" ta="center">
                        {t('setting.exportImportSettings_destructiveWarning').toString()}
                    </Text>
                    <Button onClick={onImportClick} variant="state-info">
                        {t('setting.exportImportSettings_importBtn').toString()}
                    </Button>
                </Stack>
            ) : null}
            {currentScreen === SCREENS.IMPORT_COMPLETE ? (
                <Text py="md" ta="center">
                    {t('setting.exportImportSettings_importSuccess').toString()}
                </Text>
            ) : null}
        </>
    );
};
