import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useLongPress } from './use-long-press';

const pointer = (clientX: number) =>
    ({ button: 0, clientX, clientY: 0, pointerType: 'mouse' }) as never;
const click = {} as never;

describe('useLongPress', () => {
    it('does not treat the click ending a mouse swipe as a tap', () => {
        const onClick = vi.fn();
        const { result } = renderHook(() => useLongPress({ onClick, onLongPress: vi.fn() }));
        const press = result.current;

        press.onPointerDownCapture();
        press.onPointerDown(pointer(0));
        press.onPointerMove(pointer(40));
        press.onPointerUp();
        press.onClick(click);
        expect(onClick).not.toHaveBeenCalled();

        press.onPointerDownCapture();
        press.onPointerDown(pointer(0));
        press.onPointerUp();
        press.onClick(click);
        expect(onClick).toHaveBeenCalledTimes(1);
    });
});
