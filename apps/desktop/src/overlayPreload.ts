import { contextBridge, ipcRenderer } from 'electron';
import type { OverlayApi, OverlayState } from './api';

const api: OverlayApi = {
  onState: (callback) => ipcRenderer.on('overlay:state', (_event, state: OverlayState) => callback(state)),
};

contextBridge.exposeInMainWorld('overlay', api);
