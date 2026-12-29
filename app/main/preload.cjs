// SPDX-License-Identifier: AGPL-3.0
// The only door between the interface and the system.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('lada', {
  platform: process.platform,
  start: call('start'), openDialog: call('openDialog'), folderDialog: call('folderDialog'), open: call('open'), thumb: call('thumb'), /* path, time, width, { stamp, near, restore, fields }: see engine/src/server.cpp */ engine: call('engine'),
  find: call('find'), findEntry: call('findEntry'), findMore: call('findMore'), giveUp: call('giveUp'), download: call('download'), downloadAll: call('downloadAll'),
  subtitleDialog: call('subtitleDialog'), subtitlesNear: call('subtitlesNear'), subtitleFile: call('subtitleFile'), fonts: call('fonts'),
  made: call('made'), readMade: call('readMade'), saveMade: call('saveMade'), savePicture: call('savePicture'), savePhoto: call('savePhoto'), savePart: call('savePart'), cutEarly: call('cutEarly'), make: call('make'), makingAt: call('makingAt'), stopMaking: call('stopMaking'), leaveMade: call('leaveMade'), modelsMissing: call('modelsMissing'),
  setSettings: call('setSettings'), remember: call('remember'), forget: call('forget'),
  episodes: call('episodes'), videosIn: call('videosIn'), lengthOf: call('lengthOf'), pictureAt: call('pictureAt'), keepPlaylist: call('keepPlaylist'),
  folder: call('folder'), folderCopies: call('folderCopies'), convertFolder: call('convertFolder'), folderVideos: call('folderVideos'),
  convert: call('convert'), photosIn: call('photosIn'), convertPhotos: call('convertPhotos'), addressOf: call('addressOf'), job: call('job'), infoOf: call('infoOf'), redraw: call('redraw'), draw: call('draw'), drawStop: call('drawStop'), reveal: call('reveal'), external: call('external'), fullscreen: call('fullscreen'), small: call('small'), close: call('close'), playing: call('playing'), tv: call('tv'), phone: call('phone'), rest: call('rest'), vanish: call('vanish'), chrome: call('chrome'), browserFolder: call('browserFolder'), browserAddress: call('browserAddress'), update: call('update'), terminal: call('terminal'), up: call('up'), taken: call('taken'), tour: call('tour'),
  pathOf: (file) => webUtils.getPathForFile(file),
  on: (name, fn) => { if (['engine', 'jobs', 'openFiles', 'menu', 'fullscreen', 'browser', 'settings', 'making', 'program', 'update', 'watch', 'small', 'seen', 'drawing', 'tv', 'phone', 'phones'].includes(name)) ipcRenderer.on(name, (_e, v) => fn(v)); },
});
ipcRenderer.on('port', (e) => window.postMessage('lada-port', '*', e.ports)); // patches and media data come over their own channel
