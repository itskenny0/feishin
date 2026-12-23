import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';

import { isShareExpiryValid } from './share-expiry';

describe('share-expiry', () => {
    describe('isShareExpiryValid', () => {
        it('treats an empty value as valid (server default expiry)', () => {
            // This is the regression: a clearable picker advertises "leave empty
            // to use the server default", so an empty value must pass.
            expect(isShareExpiryValid('')).toBe(true);
            expect(isShareExpiryValid(null)).toBe(true);
            expect(isShareExpiryValid(undefined)).toBe(true);
        });

        it('accepts a future date', () => {
            const future = dayjs().add(1, 'year').format('YYYY-MM-DD HH:mm:ss');
            expect(isShareExpiryValid(future)).toBe(true);
        });

        it('rejects a past date', () => {
            const past = dayjs().subtract(1, 'minute').format('YYYY-MM-DD HH:mm:ss');
            expect(isShareExpiryValid(past)).toBe(false);
        });
    });
});
