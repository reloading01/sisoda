import { contextBridge, ipcRenderer } from 'electron';
import type { StartApi, StartInit, StartState } from './api';

const api: StartApi = {
  init: () => ipcRenderer.invoke('start:init') as Promise<StartInit>,
  onState: (callback) => ipcRenderer.on('start:state', (_event, state: StartState) => callback(state)),
  onLeave: (callback) => ipcRenderer.on('start:leave', () => callback()),
  retry: () => ipcRenderer.send('start:retry'),
};

contextBridge.exposeInMainWorld('start', api);
