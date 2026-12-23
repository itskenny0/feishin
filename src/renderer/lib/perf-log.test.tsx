import { render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { perfMarkNav, usePerfRouteMount } from '/@/renderer/lib/perf-log';

const Page = () => {
    usePerfRouteMount('page');
    return null;
};

const Layout = ({ navigationId, path }: { navigationId?: string; path: string }) => {
    perfMarkNav(path, navigationId);
    return <Page key={`${path}-${navigationId}`} />;
};

beforeEach(() => void vi.useFakeTimers({ toFake: ['performance'] }));
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it('logs the opened page with the time since its own navigation', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const routes = () =>
        info.mock.calls.filter(([event]) => event === '[perf] route').map(([, data]) => data);

    const { rerender } = render(<Layout path="/a" />);
    vi.advanceTimersByTime(5000);
    rerender(<Layout path="/b" />);
    // A later render of the same navigation must not move the mark
    vi.advanceTimersByTime(300);
    rerender(<Layout path="/b" />);

    // A second search opens the results page again on the same path
    rerender(<Layout navigationId="1" path="/search" />);
    vi.advanceTimersByTime(8000);
    rerender(<Layout navigationId="2" path="/search" />);

    expect(routes()).toEqual([
        { ms: 0, name: 'page', path: '/a' },
        { ms: 0, name: 'page', path: '/b' },
        { ms: 0, name: 'page', path: '/search' },
        { ms: 0, name: 'page', path: '/search' },
    ]);

    perfMarkNav('/c');
    vi.advanceTimersByTime(200);
    render(<Layout path="/c" />);
    expect(routes().at(-1)).toEqual({ ms: 200, name: 'page', path: '/c' });
});
