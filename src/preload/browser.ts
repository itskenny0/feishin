import { ipcRenderer } from 'electron';

const exit = () => {
    ipcRenderer.send('window-close');
};

const maximize = () => {
    ipcRenderer.send('window-maximize');
};

const minimize = () => {
    ipcRenderer.send('window-minimize');
};

const quit = () => {
    ipcRenderer.send('window-quit');
};

const devtools = () => {
    ipcRenderer.send('window-dev-tools');
};

const clearCache = (): Promise<void> => {
    return ipcRenderer.invoke('window-clear-cache');
};

// Remembered here because a component can mount long after the window changed state.
let maximized = false;
let visible = true;

ipcRenderer.on('window-maximized', (_event, value: boolean) => {
    maximized = value;
});
ipcRenderer.on('window-visibility', (_event, value: boolean) => {
    visible = value;
});

const isMaximized = () => maximized;
const isVisible = () => visible;

const onMaximizedChange = (cb: (maximized: boolean) => void) => {
    const listener = (_event: unknown, value: boolean) => cb(value);
    ipcRenderer.on('window-maximized', listener);
    return () => {
        ipcRenderer.removeListener('window-maximized', listener);
    };
};

const onVisibilityChange = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('window-visibility', listener);
    return () => {
        ipcRenderer.removeListener('window-visibility', listener);
    };
};

export const browser = {
    clearCache,
    devtools,
    exit,
    isMaximized,
    isVisible,
    maximize,
    minimize,
    onMaximizedChange,
    onVisibilityChange,
    quit,
};

export type Browser = typeof browser;
