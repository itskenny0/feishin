import { ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';

import {
    SettingOption,
    SettingsSection,
} from '/@/renderer/features/settings/components/settings-section';
import { useSettingsStore, useSettingsStoreActions } from '/@/renderer/store/settings.store';
import { Switch } from '/@/shared/components/switch/switch';

/**
 * Power-user toggles that bend the responsive layout out of shape on
 * purpose. Lives under Advanced — most users should never need these,
 * but the "force mobile shell" override is the only way to opt into
 * the Spotify-style touch UI on a wide display.
 */
export const MobileOverridesSettings = () => {
    const { t } = useTranslation();
    const settings = useSettingsStore((state) => state.general);
    const { setSettings } = useSettingsStoreActions();

    const handleSetMobileShellForce = (e: ChangeEvent<HTMLInputElement>) => {
        setSettings({
            general: {
                mobileShellForce: e.target.checked,
            },
        });
    };

    const options: SettingOption[] = [
        {
            control: (
                <Switch
                    aria-label={t('setting.forceMobileShell')}
                    checked={settings.mobileShellForce}
                    onChange={handleSetMobileShellForce}
                />
            ),
            description: t('setting.forceMobileShell', { context: 'description' }),
            title: t('setting.forceMobileShell'),
        },
    ];

    return <SettingsSection options={options} title={t('page.setting.mobileOverrides')} />;
};
