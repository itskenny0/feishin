import { describe, expect, it } from 'vitest';

import i18n, { languages } from './i18n';

const localeFiles = Object.keys(import.meta.glob('./locales/*.json')).map((path) =>
    path.slice('./locales/'.length, -'.json'.length),
);

describe('i18n', () => {
    it('offers every shipped locale in the language list', () => {
        expect(languages.map((language) => language.value).sort()).toEqual(localeFiles.sort());
    });

    it('falls back to English for untranslated strings shipped as ""', () => {
        // synthetic bundle: a shipped locale's "" entries vanish as translators fill them in
        i18n.addResourceBundle('xx', 'translation', { common: { setting_other: '' } });

        expect(i18n.t('common.setting', { count: 2, lng: 'xx' })).toBe('Settings');
    });
});
