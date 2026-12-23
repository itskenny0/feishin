import type { BrowserWindow } from 'electron';

import { autoUpdater } from 'electron-updater';

import log, { autoUpdaterLogInterface } from './logger';

import { isMacOS } from '/@/main/env';

// Point the desktop autoUpdater at the fork's releases rather than upstream
// jeffvli/feishin so users on this build actually receive the fork's updates.
// The web/Android side polls the same repo via use-github-releases-updater.ts
// so every platform converges on a single source of truth.
const GITHUB_UPDATER_CONFIG = {
    owner: 'itskenny0',
    provider: 'github' as const,
    repo: 'feishin',
};

type UpdaterInstance = typeof autoUpdater;

// The fork is a single rolling release channel: always pull the newest GitHub
// release from GITHUB_UPDATER_CONFIG. A leftover upstream `release_channel`
// (alpha/beta) in the main store must not steer the updater, since the fork
// publishes no alpha/beta channel files.
export class AppUpdater {
    constructor(getMainWindow: () => BrowserWindow | null) {
        const updater = configureAndGetUpdater();
        attachUpdaterMilestoneLogs(updater);

        if (isMacOS()) {
            autoUpdater.autoDownload = false;
            autoUpdater
                .checkForUpdates()
                .then((result) => {
                    if (result?.isUpdateAvailable) {
                        log.info('Updater check complete', {
                            available: true,
                            version: result.updateInfo.version,
                        });
                        getMainWindow()?.webContents.send(
                            'update-available',
                            result.updateInfo.version,
                        );
                    } else {
                        log.info('Updater check complete', { available: false });
                    }
                })
                .catch((err) => log.error('Check for updates failed', err));
        } else {
            autoUpdater
                .checkForUpdatesAndNotify()
                .catch((err) => log.error('Check for updates failed', err));
        }
    }
}

function attachUpdaterMilestoneLogs(updater: UpdaterInstance): void {
    let downloadStarted = false;

    updater.on('checking-for-update', () => {
        log.info('Updater checking for update');
    });

    updater.on('update-available', (info) => {
        log.info('Updater update available', { version: info.version });
    });

    updater.on('update-not-available', (info) => {
        log.info('Updater update not available', { version: info.version });
    });

    updater.on('download-progress', () => {
        if (!downloadStarted) {
            downloadStarted = true;
            log.info('Updater download starting');
        }
    });

    updater.on('update-downloaded', (info) => {
        log.info('Updater download complete', { version: info.version });
    });

    updater.on('error', (error) => {
        log.error('Updater error', error);
    });
}

function configureAndGetUpdater(): UpdaterInstance {
    autoUpdater.logger = autoUpdaterLogInterface;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.autoRunAppAfterInstall = true;
    // Pin the feed at runtime so the fork always pulls releases from
    // itskenny0/feishin regardless of the bundled app-update.yml.
    autoUpdater.setFeedURL(GITHUB_UPDATER_CONFIG);
    autoUpdater.channel = 'latest';
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = false;

    return autoUpdater;
}
