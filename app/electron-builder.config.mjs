// SPDX-License-Identifier: AGPL-3.0
// How the app is packed. `bundle.mjs` has laid out the engine and the licences before. What is made lies in dist/.
// A Mac build is signed when a certificate is given (CSC_LINK, CSC_KEY_PASSWORD), and looked at by Apple ("notarized") when
// an Apple Account is too (APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID). Without them it runs on the computer that
// made it, which is enough to use it there. Either way it runs under the same limits (Apple's hardened runtime).
import { existsSync, renameSync } from 'node:fs';
import path from 'node:path';
import { videoExtensions } from './main/files.js';

const signed = !!(process.env.CSC_LINK || process.env.CSC_NAME), allowed = `assets/mac/${signed ? 'allowed' : 'allowed-unsigned'}.plist`, why = 'Beryl opens the videos you choose there, finds subtitles next to them and saves converted and downloaded videos.';

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'com.hydor.beryl', productName: 'Beryl', copyright: 'Copyright © 2026 Chris Samarinas and the Beryl contributors. AGPL-3.0.',
  directories: { output: '../dist', buildResources: 'assets' }, files: ['main/**', 'ui/**', 'package.json', '!**/.DS_Store', '!node_modules/**'],
  extraResources: [{ from: '../build/bundle/engine', to: 'engine' }, { from: '../build/bundle/licenses', to: 'licenses' }, { from: '../extension', to: 'extension', filter: ['**/*', '!**/.DS_Store'] }],
  /** Electron comes with its licence and Chromium's: they belong with the others. */
  afterPack: ({ appOutDir, packager }) => {
    const own = packager.getResourcesDir(appOutDir);
    for (const [file, name] of [['LICENSE.electron.txt', 'Electron.txt'], ['LICENSES.chromium.html', 'Chromium.html']]) { const at = [own, appOutDir].map((d) => path.join(d, file)).find((p) => existsSync(p)); if (!at) throw new Error(`${file} is not where it was expected`); renameSync(at, path.join(own, 'licenses', name)); }
  },
  electronLanguages: ['en', 'en-US'], // the app is in English
  npmRebuild: false, artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  // Electron's switches: this app can not be used as a plain Node with its permissions, nor be given other code to run
  electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true, grantFileProtocolExtraPrivileges: false },
  mac: {
    category: 'public.app-category.video', target: ['dmg', 'zip'], icon: 'assets/icon.icns', minimumSystemVersion: '15.0', hardenedRuntime: true, entitlements: allowed, entitlementsInherit: allowed, ...(signed ? { notarize: !!process.env.APPLE_TEAM_ID } : { identity: '-', notarize: false }),
    extendInfo: {
      LSArchitecturePriority: ['arm64'], CFBundleDevelopmentRegion: 'en', CFBundleURLTypes: [{ CFBundleURLName: 'Beryl', CFBundleTypeRole: 'Viewer', CFBundleURLSchemes: ['beryl', 'lada-player'] }],
      CFBundleDocumentTypes: [{ CFBundleTypeName: 'Video', LSItemContentTypes: ['public.movie', 'public.video'] }, { CFBundleTypeName: 'Video file', CFBundleTypeExtensions: videoExtensions }].map((t) => ({ CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', ...t })),
      ...Object.fromEntries(['DesktopFolder', 'DocumentsFolder', 'DownloadsFolder', 'RemovableVolumes', 'NetworkVolumes'].map((k) => [`NS${k}UsageDescription`, why])),
      // Electron asks for these by itself; Beryl never does
      ...Object.fromEntries(['AudioCapture', 'BluetoothAlways', 'BluetoothPeripheral', 'Camera', 'Microphone'].map((k) => [`NS${k}UsageDescription`, null])),
    },
  },
  dmg: { title: 'Beryl', contents: [{ x: 150, y: 200 }, { x: 390, y: 200, type: 'link', path: '/Applications' }], window: { width: 540, height: 380 } },
};
