// Writes a download table to the top of a GitHub release's notes, built from
// the files attached to it. Safe to re-run: the table is replaced in place.
//
// Usage: node scripts/update-release-downloads.mjs <tag> [--dry-run]
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { execFileSync } from 'node:child_process';

const START = '<!-- downloads:start -->';
const END = '<!-- downloads:end -->';
const REPO = process.env.GITHUB_REPOSITORY || 'itskenny0/feishin';

// [platform, architecture, [[link label, asset name suffix], ...]]
const ROWS = [
    [
        'Windows',
        'x64',
        [
            ['Installer', '-win-x64.exe'],
            ['Portable', '-win-x64-portable.exe'],
            ['zip', '-win-x64.zip'],
        ],
    ],
    [
        'Windows',
        'arm64',
        [
            ['Installer', '-win-arm64.exe'],
            ['Portable', '-win-arm64-portable.exe'],
            ['zip', '-win-arm64.zip'],
        ],
    ],
    [
        'Windows',
        'x64 + arm64',
        [
            ['Installer', '-win.exe'],
            ['Portable', '-win-portable.exe'],
        ],
    ],
    [
        'macOS',
        'Apple Silicon',
        [
            ['dmg', '-mac-arm64.dmg'],
            ['zip', '-mac-arm64.zip'],
        ],
    ],
    [
        'macOS',
        'Intel',
        [
            ['dmg', '-mac-x64.dmg'],
            ['zip', '-mac-x64.zip'],
        ],
    ],
    [
        'Linux',
        'x64',
        [
            ['AppImage', '-linux-x86_64.AppImage'],
            ['deb', '-linux-amd64.deb'],
            ['tar.xz', '-linux-x64.tar.xz'],
        ],
    ],
    [
        'Linux',
        'arm64',
        [
            ['AppImage', '-linux-arm64.AppImage'],
            ['deb', '-linux-arm64.deb'],
            ['tar.xz', '-linux-arm64.tar.xz'],
        ],
    ],
    ['Android', 'Universal', [['apk', '-android.apk']]],
    ['iOS', 'arm64', [['ipa (unsigned, for sideloading)', '-ios-unsigned.ipa']]],
];

const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input });

const renderTable = (assets) => {
    const rows = ROWS.map(([platform, arch, files]) => {
        const links = files.flatMap(([label, suffix]) => {
            const asset = assets.find(({ name }) => name.endsWith(suffix));
            return asset ? [`[${label}](${asset.url})`] : [];
        });
        return links.length > 0 && `| ${platform} | ${arch} | ${links.join(' / ')} |`;
    }).filter(Boolean);

    return [
        START,
        '## Downloads',
        '',
        '| Platform | Architecture | Files |',
        '| --- | --- | --- |',
        ...rows,
        END,
    ].join('\n');
};

const [tag, flag] = process.argv.slice(2);
if (!tag) throw new Error('Usage: update-release-downloads.mjs <tag> [--dry-run]');

// The platform jobs finish independently and can overwrite each other with an
// older file list, so check the result and redo it until it matches.
for (let attempt = 0; attempt < 5; attempt += 1) {
    const release = JSON.parse(gh(['release', 'view', tag, '-R', REPO, '--json', 'assets,body']));
    const table = renderTable(release.assets);
    const body = release.body.replaceAll('\r\n', '\n');
    const start = body.indexOf(START);
    const end = body.indexOf(END);
    const rest =
        start >= 0 && end > start ? body.slice(0, start) + body.slice(end + END.length) : body;
    const next = `${table}\n\n${rest.trim()}\n`;

    if (flag === '--dry-run') {
        console.log(next);
        break;
    }
    if (body.trim() === next.trim()) {
        console.log(`Download table for ${tag} is up to date.`);
        break;
    }
    gh(['release', 'edit', tag, '-R', REPO, '--notes-file', '-'], next);
}
