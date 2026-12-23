/**
 * Releases up to 1.17 registered a worker under /assets/ that precached every
 * file but, being out of scope, never controlled the page. For the same reason
 * the browser never checks it for updates, so it has to be removed from here.
 */
export const removeLegacyServiceWorker = async (): Promise<void> => {
    if (!('serviceWorker' in navigator)) return;

    const registrations = await navigator.serviceWorker.getRegistrations();
    const legacy = registrations.filter(({ scope }) => scope.endsWith('/assets/'));
    if (legacy.length === 0) return;

    await Promise.all(legacy.map((registration) => registration.unregister()));
    const names = await caches.keys();
    await Promise.all(
        names
            .filter((name) => legacy.some(({ scope }) => name.endsWith(scope)))
            .map((name) => caches.delete(name)),
    );
    console.info('[boot] removed the legacy service worker', { count: legacy.length });
};
