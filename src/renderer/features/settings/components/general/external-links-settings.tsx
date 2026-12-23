import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
    SettingOption,
    SettingsSection,
} from '/@/renderer/features/settings/components/settings-section';
import { useGeneralSettings, useSettingsStoreActions } from '/@/renderer/store/settings.store';
import { Switch } from '/@/shared/components/switch/switch';

export const ExternalLinksSettings = memo(() => {
    const { t } = useTranslation();
    const settings = useGeneralSettings();
    const { setSettings } = useSettingsStoreActions();

    // The album and artist pages need both switches on to show any provider
    const linksHidden = !settings.socialLinksDisplay || !settings.externalLinks;

    const options: SettingOption[] = [
        {
            control: (
                <Switch
                    defaultChecked={settings.genresDisplay}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                genresDisplay: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.genresDisplay', {
                context: 'description',
                defaultValue: 'Show the genres section on album & artist pages',
            }),
            title: t('setting.genresDisplay', { defaultValue: 'Show genres' }),
        },
        {
            control: (
                <Switch
                    defaultChecked={settings.socialLinksDisplay}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                socialLinksDisplay: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.socialLinksDisplay', {
                context: 'description',
                defaultValue: 'Show the external/social links block on album & artist pages',
            }),
            title: t('setting.socialLinksDisplay', { defaultValue: 'Show social links' }),
        },
        {
            control: (
                <Switch
                    defaultChecked={settings.externalLinks}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                externalLinks: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.externalLinks', {
                context: 'description',
            }),
            indent: true,
            isHidden: !settings.socialLinksDisplay,
            title: t('setting.externalLinks'),
        },
        {
            control: (
                <Switch
                    defaultChecked={settings.lastFM}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                lastFM: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.lastfm', {
                context: 'description',
            }),
            indent: true,
            isHidden: linksHidden,
            title: t('setting.lastfm'),
        },
        {
            control: (
                <Switch
                    defaultChecked={settings.listenBrainz}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                listenBrainz: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.listenbrainz', {
                context: 'description',
            }),
            indent: true,
            isHidden: linksHidden,
            title: t('setting.listenbrainz'),
        },
        {
            control: (
                <Switch
                    defaultChecked={settings.musicBrainz}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                musicBrainz: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.musicbrainz', {
                context: 'description',
            }),
            indent: true,
            isHidden: linksHidden,
            title: t('setting.musicbrainz'),
        },
        {
            control: (
                <Switch
                    defaultChecked={settings.qobuz}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                qobuz: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.qobuz', {
                context: 'description',
            }),
            indent: true,
            isHidden: linksHidden,
            title: t('setting.qobuz'),
        },
        {
            control: (
                <Switch
                    defaultChecked={settings.spotify}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                spotify: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.spotify', {
                context: 'description',
            }),
            indent: true,
            isHidden: linksHidden,
            title: t('setting.spotify'),
        },
        {
            control: (
                <Switch
                    defaultChecked={settings.nativeSpotify}
                    onChange={(e) => {
                        setSettings({
                            general: {
                                ...settings,
                                nativeSpotify: e.currentTarget.checked,
                            },
                        });
                    }}
                />
            ),
            description: t('setting.nativeSpotify', {
                context: 'description',
            }),
            indent: true,
            isHidden: linksHidden || !settings.spotify,
            title: t('setting.nativeSpotify'),
        },
    ];

    return <SettingsSection options={options} title={t('common.externalLinks')} />;
});
