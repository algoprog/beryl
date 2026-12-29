// SPDX-License-Identifier: AGPL-3.0
// How the app is packed, on the kind of computer it is for. `bundle.mjs` has laid out the engine and the licences before. What is made
// lies in dist/.
// A Mac build is signed when a certificate is given (CSC_LINK, CSC_KEY_PASSWORD), and looked at by Apple ("notarized") when
// an Apple Account is too (APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID). Without them it runs on the computer that
// made it, which is enough to use it there. Either way it runs under the same limits (Apple's hardened runtime).
import { existsSync, renameSync } from 'node:fs';
import path from 'node:path';
import { pictureExtensions, videoExtensions } from './main/files.js';

const signed = !!(process.env.CSC_LINK || process.env.CSC_NAME), allowed = `assets/mac/${signed ? 'allowed' : 'allowed-unsigned'}.plist`, why = 'Beryl opens the videos you choose there, finds subtitles next to them and saves converted and downloaded videos.';

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'com.hydor.beryl', productName: 'Beryl', copyright: 'Copyright © 2026 Chris Samarinas and the Beryl contributors. AGPL-3.0.',
  directories: { output: '../dist', buildResources: 'assets' }, files: ['main/**', 'ui/**', 'phone/**', 'package.json', '!**/.DS_Store', '!node_modules/**'],
  extraResources: [{ from: '../build/bundle/engine', to: 'engine' }, { from: '../build/bundle/bin', to: 'bin' } /* the command for a terminal */, { from: '../build/bundle/licenses', to: 'licenses' }, { from: 'assets/tour', to: 'tour', filter: ['*.mp4', '*.srt'] }, { from: '../extension', to: 'extension', filter: ['**/*', '!**/.DS_Store'] }],
  /** Electron comes with its licence and Chromium's: they belong with the others. */
  afterPack: ({ appOutDir, packager }) => {
    const own = packager.getResourcesDir(appOutDir);
    for (const [file, name] of [['LICENSE.electron.txt', 'Electron.txt'], ['LICENSES.chromium.html', 'Chromium.html']]) { const at = [own, appOutDir].map((d) => path.join(d, file)).find((p) => existsSync(p)); if (!at) throw new Error(`${file} is not where it was expected`); renameSync(at, path.join(own, 'licenses', name)); }
  },
  electronLanguages: ['en', 'en-US'], // the app is in English
  npmRebuild: false, publish: null /* GitHub publishes it (.github/workflows/desktop.yml), and the app has its own way to new versions (main/updates.js) */, artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  // Electron's switches: this app can not be given other code to run. On a Mac it can't be used as a plain Node either, with its permissions;
  // elsewhere yt-dlp needs one for YouTube (main/program.js)
  electronFuses: { runAsNode: process.platform !== 'darwin', enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true, grantFileProtocolExtraPrivileges: false },
  mac: {
    category: 'public.app-category.video', target: ['dmg', 'zip'], icon: 'assets/icon.icns', minimumSystemVersion: '15.0', hardenedRuntime: true, entitlements: allowed, entitlementsInherit: allowed, ...(signed ? { notarize: !!process.env.APPLE_TEAM_ID } : { identity: '-', notarize: false }),
    extendInfo: {
      LSArchitecturePriority: [process.arch === 'arm64' ? 'arm64' : 'x86_64'], CFBundleDevelopmentRegion: 'en', CFBundleURLTypes: [{ CFBundleURLName: 'Beryl', CFBundleTypeRole: 'Viewer', CFBundleURLSchemes: ['beryl', 'lada-player'] }],
      CFBundleDocumentTypes: [{ CFBundleTypeName: 'Video', LSItemContentTypes: ['public.movie', 'public.video'] }, { CFBundleTypeName: 'Video file', CFBundleTypeExtensions: videoExtensions }, { CFBundleTypeName: 'Picture', CFBundleTypeExtensions: pictureExtensions }].map((t) => ({ CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', ...t })),
      ...Object.fromEntries(['DesktopFolder', 'DocumentsFolder', 'DownloadsFolder', 'RemovableVolumes', 'NetworkVolumes'].map((k) => [`NS${k}UsageDescription`, why])),
      NSLocalNetworkUsageDescription: 'Beryl looks for Chromecasts and TVs with Google TV when you want to show a video on one.', NSBonjourServices: ['_googlecast._tcp'],
      // Electron asks for these by itself; Beryl never does
      ...Object.fromEntries(['AudioCapture', 'BluetoothAlways', 'BluetoothPeripheral', 'Camera', 'Microphone'].map((k) => [`NS${k}UsageDescription`, null])),
    },
  },
  dmg: { title: 'Beryl', contents: [{ x: 150, y: 200 }, { x: 390, y: 200, type: 'link', path: '/Applications' }], window: { width: 540, height: 380 } },
  win: { target: ['nsis'], icon: 'assets/icon.ico', extraResources: [{ from: 'assets/icon.ico', to: 'icon.ico' }] /* for the icon next to the clock */ },
  // it is installed for one user, so it needs no program that asks for the administrator. What Windows is told about it: assets/installer.nsh
  nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, packElevateHelper: false },
  // the older AppImage needs a library that new systems no longer have, and always runs without Chromium's sandbox; this one leaves the
  // sandbox out only where the system does not allow it
  toolsets: { appimage: '1.0.3' },
  linux: {
    target: ['AppImage', 'deb'], icon: 'assets/icons', category: 'AudioVideo;Video;Player', synopsis: 'Plays videos, restored, sharper and smoother', maintainer: 'Beryl contributors', desktop: { entry: { Keywords: 'video;movie;film;player;subtitles;convert;download;' } },
    mimeTypes: [...['mp4', 'x-matroska', 'webm', 'quicktime', 'x-msvideo', 'x-ms-wmv', 'x-ms-asf', 'x-flv', 'mp2t', 'mpeg', 'ogg', '3gpp', 'vnd.divx'].map((t) => `video/${t}`), 'application/mxf', 'application/vnd.rn-realmedia-vbr', 'x-scheme-handler/beryl' /* so that the extension can start it */],
    extraResources: [{ from: 'assets/icons/256x256.png', to: 'icon.png' }], // for the windows themselves: an AppImage installs nothing that would tell the desktop which icon is theirs
    syncDesktopName: true,
  },
  deb: { recommends: ['libvulkan1', 'mesa-vulkan-drivers'] /* the way to the graphics chip; most have it */, afterInstall: '../build/bundle/after-install.tpl', afterRemove: '../build/bundle/after-remove.tpl' }, // the usual ones, but for what /usr/bin/beryl leads to (bundle.mjs)
};
