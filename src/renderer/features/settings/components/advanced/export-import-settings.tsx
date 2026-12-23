import { openModal } from '@mantine/modals';
import { t } from 'i18next';
import { memo, useCallback } from 'react';

import { ExportImportSettingsModal } from '/@/renderer/components/export-import-settings-modal/export-import-settings-modal';
import {
    SettingOption,
    SettingsSection,
} from '/@/renderer/features/settings/components/settings-section';
import { openResetSettingsModal } from '/@/renderer/features/settings/utils/open-reset-settings-modal';
import { useSettingsForExport } from '/@/renderer/store';
import { saveTextFile } from '/@/renderer/utils/save-text-file';
import { Button } from '/@/shared/components/button/button';

export const ExportImportSettings = memo(() => {
    const settingForExport = useSettingsForExport();

    const onExportSettings = useCallback(() => {
        void saveTextFile(
            'feishin-settings.json',
            JSON.stringify(settingForExport),
            'application/json',
        );
    }, [settingForExport]);

    const openImportModal = () => {
        openModal({
            children: <ExportImportSettingsModal />,
            size: 'lg',
            title: t('setting.exportImportSettings_importModalTitle'),
        });
    };

    const options: SettingOption[] = [
        {
            control: (
                <>
                    <Button onClick={onExportSettings} size="compact-sm">
                        {t('setting.exportImportSettings_control_exportText')}
                    </Button>
                    <Button onClick={openImportModal} size="compact-sm">
                        {t('setting.exportImportSettings_control_importText')}
                    </Button>
                </>
            ),
            description: t('setting.exportImportSettings_control_description'),
            title: t('setting.exportImportSettings_control_title'),
        },
        {
            control: (
                <Button onClick={openResetSettingsModal} size="compact-sm" variant="default">
                    {t('common.resetToDefault')}
                </Button>
            ),
            description: t('setting.resetToDefault', {
                context: 'description',
                defaultValue: 'Clear all saved settings and restore the defaults.',
            }),
            title: t('common.resetToDefault'),
        },
    ];

    return <SettingsSection options={options} title={t('page.setting.exportImport')} />;
});
