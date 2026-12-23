import isElectron from 'is-electron';

const browser = isElectron() ? window.api.browser : null;

/**
 * Whether nobody can see the app. On desktop document.hidden stays false even with the window
 * minimized or closed to the tray (background throttling is off), so main reports it instead.
 */
export const isWindowHidden = (): boolean => document.hidden || browser?.isVisible() === false;

export const onWindowVisibilityChange = (cb: () => void): (() => void) => {
    document.addEventListener('visibilitychange', cb);
    const unsubscribe = browser?.onVisibilityChange(cb);
    return () => {
        document.removeEventListener('visibilitychange', cb);
        unsubscribe?.();
    };
};
