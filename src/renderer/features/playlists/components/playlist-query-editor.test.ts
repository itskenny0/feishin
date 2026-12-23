import { describe, expect, it } from 'vitest';

import { parseRulesJsonToSaveArgs } from '/@/renderer/features/playlists/components/playlist-query-editor';

describe('parseRulesJsonToSaveArgs', () => {
    it('keeps the rules and the limit and sort', () => {
        expect(parseRulesJsonToSaveArgs({ any: [{ is: { year: 1 } }], limit: 5 })).toEqual({
            extraFilters: { limit: 5 },
            filter: { any: [{ is: { year: 1 } }] },
        });
    });

    it('refuses JSON without a rule list instead of saving match-all', () => {
        expect(() => parseRulesJsonToSaveArgs({ al: [] })).toThrow();
        expect(() => parseRulesJsonToSaveArgs({ all: 'x' })).toThrow();
    });
});
