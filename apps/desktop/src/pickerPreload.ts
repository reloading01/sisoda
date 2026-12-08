import { contextBridge, ipcRenderer } from 'electron';
import type { PickerApi, PickerInit } from './api';

const api: PickerApi = {
  init: () => ipcRenderer.invoke('picker:init') as Promise<PickerInit>,
  choose: (choice) => ipcRenderer.send('picker:choose', choice),
  openScreenSettings: () => ipcRenderer.send('picker:open-screen-settings'),
};

contextBridge.exposeInMainWorld('picker', api);
