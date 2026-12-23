import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';

import { useLocalStorage } from '/@/shared/hooks/use-local-storage';

it('returns the stored value on the first render', () => {
    localStorage.setItem('skip-duplicates', 'false');
    const renders: boolean[] = [];
    renderHook(() => {
        const [value] = useLocalStorage({ defaultValue: true, key: 'skip-duplicates' });
        renders.push(value);
    });
    expect(renders[0]).toBe(false);
});
