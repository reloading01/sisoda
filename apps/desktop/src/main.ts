import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray,
  WebContentsView,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type Rectangle,
} from 'electron';
import type { DesktopSettings, DesktopSettingsChange, SpotifyState, StartInit, StartState, TitleBarColors } from './api';
import { applyOverlaySetting, closeOverlay, overlayHotkey, parseOverlayState, setOverlayState } from './overlay';
import { onPushToTalk, pushToTalkState, retryPushToTalk, setPushToTalkKey, stopPushToTalk } from './ptt';
import { gameState, runningProcesses, setCustomGames, startGameDetection, stopGameDetection } from './games';
import { handleDisplayMedia } from './screenShare';
import { loadSettings, saveSettings, settings } from './settings';
import { spotifyNowPlaying, startSpotifyDetection, stopSpotifyDetection } from './spotify';
import { onStreamingApp, streamingAppRunning } from './streaming';
import { lang, strings } from './strings';
import { colors, titleBarHeight } from './theme';
import { checkForUpdates, installUpdate, onUpdateState, startUpdateChecks, updateState } from './updates';

const isMac = process.platform === 'darwin';
const resources = path.join(__dirname, '..', 'resources');

// Only an unpackaged dev run may point elsewhere; a packaged app always opens package.json's homepage.
function startUrl() {
  const override = process.argv.find((a) => a.startsWith('--url='))?.slice('--url='.length) ?? process.env.SISODA_URL;
  const { homepage } = require('../package.json') as { homepage: string };
  return new URL(!app.isPackaged && override ? override : homepage);
}

const appUrl = startUrl();
const appOrigin = appUrl.origin;
const trustLocalhostCerts = !app.isPackaged && appUrl.hostname === 'localhost';
// Signed-out visitors are sent on to /login by the web app; the landing page is for browsers.
const homeUrl = new URL(appUrl.pathname === '/' ? '/app' : appUrl.pathname, appOrigin).href;

function fromApp(url: string | undefined) {
  if (!url) return false;
  try {
    return new URL(url).origin === appOrigin;
  } catch {
    return false;
  }
}

function openExternal(url: string) {
  try {
    if (['http:', 'https:', 'mailto:'].includes(new URL(url).protocol)) void shell.openExternal(url);
  } catch {
    // Not a URL: nothing to open.
  }
}

// sisoda://invite/CODE -> /invite/CODE on the site.
function deepLinkPath(link: string) {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== 'sisoda:') return null;
  const target = `/${url.hostname}${url.pathname}`.replace(/\/+$/, '');
  return /^\/[\w-]+(\/[\w-]+)*$/.test(target) ? target : null;
}

// Windows gets this argument from the login item; macOS reports a login launch itself.
const loginArgs = ['--hidden'];
const openedAtLogin = isMac ? app.getLoginItemSettings().wasOpenedAtLogin : process.argv.includes('--hidden');

function launchAtLogin() {
  return process.platform === 'linux' ? null : app.getLoginItemSettings({ args: loginArgs }).openAtLogin;
}

let hardwareAccelerationActive = true;

function desktopSettings(): DesktopSettings {
  return {
    launchAtLogin: launchAtLogin(),
    startHidden: settings.startHidden,
    closeToTray: settings.closeToTray,
    hardwareAcceleration: settings.hardwareAcceleration,
    hardwareAccelerationActive,
    overlay: settings.overlay,
    overlayHotkey,
  };
}

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let pendingPath: string | null = null;

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  if (isMac) app.focus({ steal: true });
  win.focus();
}

function openPath(target: string) {
  if (!win) {
    pendingPath = target;
    return;
  }
  void win.loadURL(new URL(target, appOrigin).href);
  showWindow();
}

function handleArgv(argv: string[]) {
  const target = argv.map(deepLinkPath).find((p) => p !== null);
  if (target) openPath(target);
}

function visibleBounds(bounds: Rectangle | undefined) {
  if (!bounds) return { width: 1280, height: 800 };
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) => bounds.x < a.x + a.width && bounds.x + bounds.width > a.x && bounds.y < a.y + a.height && bounds.y + bounds.height > a.y);
  return onScreen ? bounds : { width: bounds.width, height: bounds.height };
}

function parseUnread(title: string) {
  const mentions = /^\((\d+)\) /.exec(title);
  return { mentions: mentions ? Number(mentions[1]) : 0, unread: mentions !== null || title.startsWith('• ') };
}

const icon = (name: string) => nativeImage.createFromPath(path.join(resources, name));

// The title changes with every channel switch; the badge and tray icon only when the count does.
let shownLabel = '';

function showUnread(title: string) {
  const { mentions, unread } = parseUnread(title);
  const label = mentions > 0 ? String(mentions) : unread ? '•' : '';
  if (label === shownLabel) return;
  shownLabel = label;
  if (isMac) {
    app.dock?.setBadge(label);
    tray?.setTitle(label ? ` ${label}` : '');
  } else {
    tray?.setImage(icon(unread ? 'tray-unread.png' : 'tray.png'));
    if (process.platform === 'win32') win?.setOverlayIcon(unread ? icon('badge.png') : null, unread ? strings().unread : '');
    else app.setBadgeCount(mentions);
  }
}

// The start screen covers the site while it loads and stands in for it while it can't be reached.
let startView: WebContentsView | null = null;
let startState: StartState = { kind: 'loading' };
let failedUrl: string | null = null;
let retryDelay = 5000;
let retryTimer: NodeJS.Timeout | undefined;
let revealTimer: NodeJS.Timeout | undefined;

function fitStartView() {
  if (!win || !startView) return;
  const { width, height } = win.getContentBounds();
  startView.setBounds({ x: 0, y: 0, width, height });
}

function setStartState(state: StartState) {
  startState = state;
  if (!win) return;
  if (!startView) {
    const view = new WebContentsView({
      webPreferences: {
        preload: path.join(__dirname, 'startPreload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    startView = view;
    view.setBackgroundColor(colors().canvas);
    view.webContents.ipc.handle('start:init', (): StartInit => ({ lang: lang(), theme: settings.theme ?? 'dark', strings: strings(), state: startState }));
    view.webContents.ipc.on('start:retry', retryNow);
    win.contentView.addChildView(view);
    fitStartView();
    void view.webContents.loadFile(path.join(resources, 'start.html'));
  } else startView.webContents.send('start:state', state);
}

function removeStartView() {
  clearTimeout(revealTimer);
  const view = startView;
  if (!view) return;
  startView = null;
  view.webContents.send('start:leave');
  setTimeout(() => {
    win?.contentView.removeChildView(view);
    view.webContents.close();
  }, 180);
}

function retryNow() {
  clearTimeout(retryTimer);
  if (!win || !failedUrl) return;
  setStartState({ kind: 'loading' });
  void win.webContents.loadURL(failedUrl);
}

function titleBarOptions(): Electron.BrowserWindowConstructorOptions {
  if (isMac) return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 13, y: 9 } };
  const bar = settings.titleBar ?? { background: colors().sunken, symbol: colors().muted };
  return { titleBarStyle: 'hidden', titleBarOverlay: { color: bar.background, symbolColor: bar.symbol, height: titleBarHeight } };
}

function createWindow() {
  const bounds = visibleBounds(settings.bounds);
  win = new BrowserWindow({
    ...bounds,
    minWidth: 940,
    minHeight: 600,
    show: false,
    title: 'Sisoda',
    backgroundColor: colors().canvas,
    ...titleBarOptions(),
    icon: isMac ? undefined : path.join(resources, 'tray.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  if (settings.maximized) win.maximize();

  const remember = () => {
    if (!win || win.isMinimized() || win.isFullScreen()) return;
    saveSettings({ maximized: win.isMaximized(), ...(win.isMaximized() ? {} : { bounds: win.getBounds() }) });
  };
  win.on('resized', remember);
  win.on('moved', remember);
  win.on('maximize', remember);
  win.on('unmaximize', remember);
  win.on('resize', fitStartView);

  win.on('close', (e) => {
    if (quitting || !settings.closeToTray) return;
    e.preventDefault();
    // A hidden full-screen window leaves an empty space behind on macOS.
    if (win?.isFullScreen()) {
      win.once('leave-full-screen', () => win?.hide());
      win.setFullScreen(false);
    } else win?.hide();
  });
  const forgetPage = () => {
    setOverlayState(null);
    watchedChannels = new Set();
    applyWatches();
  };
  win.on('closed', () => {
    win = null;
    forgetPage();
  });
  // A reload or a new page drops the voice connection and the page's listeners, so both wait for the page to report again.
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) forgetPage();
  });

  setStartState({ kind: 'loading' });
  // The start screen is local, so it paints at once; a login launch can stay in the tray.
  startView!.webContents.once('did-finish-load', () => {
    if (!(openedAtLogin && settings.startHidden)) win?.show();
  });

  const contents = win.webContents;
  contents.on('page-title-updated', (_e, title) => showUnread(title));
  contents.on('did-fail-load', (_e, code, _description, url, isMainFrame) => {
    // -3 is ERR_ABORTED: a newer navigation replaced this one.
    if (!isMainFrame || code === -3 || !fromApp(url)) return;
    failedUrl = url;
    setStartState({ kind: 'offline', retryInMs: retryDelay });
    clearTimeout(retryTimer);
    retryTimer = setTimeout(retryNow, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 60_000);
  });
  contents.on('did-finish-load', () => {
    // A failed load also finishes, with Chromium's error page under the offline screen.
    if (!fromApp(contents.getURL()) || !startView || startState.kind !== 'loading') return;
    retryDelay = 5000;
    // The page calls ready() once its first screen is up; a site without that call is revealed anyway.
    clearTimeout(revealTimer);
    revealTimer = setTimeout(removeStartView, 2500);
  });

  void contents.loadURL(pendingPath ? new URL(pendingPath, appOrigin).href : homeUrl);
  pendingPath = null;
}

function openSettings() {
  showWindow();
  win?.webContents.send('desktop:open-settings');
}

function checkFromMenu() {
  openSettings();
  void checkForUpdates();
}

function buildMenu() {
  const t = strings();
  const site = (pathname: string) => () => openExternal(new URL(pathname, appOrigin).href);
  const edit: MenuItemConstructorOptions = {
    label: t.edit,
    submenu: [
      { label: t.undo, role: 'undo' },
      { label: t.redo, role: 'redo' },
      { type: 'separator' },
      { label: t.cut, role: 'cut' },
      { label: t.copy, role: 'copy' },
      { label: t.paste, role: 'paste' },
      { label: t.selectAll, role: 'selectAll' },
    ],
  };
  const view: MenuItemConstructorOptions = {
    label: t.view,
    submenu: [
      { label: t.reload, role: 'reload' },
      ...(app.isPackaged ? [] : [{ label: t.devTools, role: 'toggleDevTools' } as const]),
      { type: 'separator' },
      { label: t.resetZoom, role: 'resetZoom' },
      { label: t.zoomIn, role: 'zoomIn' },
      { label: t.zoomOut, role: 'zoomOut' },
      { type: 'separator' },
      { label: t.fullScreen, role: 'togglefullscreen' },
    ],
  };
  const help: MenuItemConstructorOptions = {
    label: t.help,
    role: 'help',
    submenu: [
      { label: t.privacy, click: site('/privacy') },
      { label: t.terms, click: site('/terms') },
      { label: t.developerDocs, click: site('/developers/docs') },
    ],
  };
  const settingsItem: MenuItemConstructorOptions = { label: t.settings, accelerator: 'CmdOrCtrl+,', click: openSettings };
  const updatesItem: MenuItemConstructorOptions = { label: t.checkUpdates, enabled: app.isPackaged, click: checkFromMenu };
  const template: MenuItemConstructorOptions[] = isMac
    ? [
        {
          label: 'Sisoda',
          submenu: [
            { label: t.about, role: 'about' },
            updatesItem,
            { type: 'separator' },
            settingsItem,
            { type: 'separator' },
            { label: t.hide, role: 'hide' },
            { label: t.hideOthers, role: 'hideOthers' },
            { label: t.showAll, role: 'unhide' },
            { type: 'separator' },
            { label: t.quit, role: 'quit' },
          ],
        },
        edit,
        view,
        {
          label: t.window,
          role: 'windowMenu',
          submenu: [
            { label: t.minimize, role: 'minimize' },
            { label: t.zoom, role: 'zoom' },
            { type: 'separator' },
            { label: t.front, role: 'front' },
            { label: t.close, role: 'close' },
          ],
        },
        help,
      ]
    : [
        { label: 'Sisoda', submenu: [settingsItem, updatesItem, { type: 'separator' }, { label: t.quit, role: 'quit' }] },
        edit,
        view,
        help,
      ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildTrayMenu() {
  const t = strings();
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: t.show, click: showWindow },
      { label: t.settings, click: openSettings },
      { type: 'separator' },
      { label: t.quit, click: () => app.quit() },
    ]),
  );
}

function createTray() {
  tray = new Tray(icon(isMac ? 'trayTemplate.png' : 'tray.png'));
  tray.setToolTip('Sisoda');
  buildTrayMenu();
  if (!isMac) tray.on('click', showWindow);
}

function contextMenu(contents: Electron.WebContents, params: Electron.ContextMenuParams) {
  const t = strings();
  const items: MenuItemConstructorOptions[] = [
    ...params.dictionarySuggestions.map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) })),
  ];
  if (items.length > 0) items.push({ type: 'separator' });
  if (params.linkURL && /^https?:/.test(params.linkURL)) items.push({ label: t.copyLink, click: () => clipboard.writeText(params.linkURL) });
  if (params.isEditable) {
    items.push(
      { label: t.cut, role: 'cut', enabled: params.editFlags.canCut },
      { label: t.copy, role: 'copy', enabled: params.editFlags.canCopy },
      { label: t.paste, role: 'paste', enabled: params.editFlags.canPaste },
      { label: t.selectAll, role: 'selectAll' },
    );
  } else if (params.selectionText) items.push({ label: t.copy, role: 'copy' });
  if (items.length > 0) Menu.buildFromTemplate(items).popup();
}

const allowedPermissions = new Set(['media', 'notifications', 'display-capture', 'fullscreen', 'clipboard-sanitized-write']);
// Video players the web app embeds after a click (PLAYABLE_FRAME_ORIGINS in @sisoda/shared) may go full screen.
const playerOrigins = new Set(['https://www.youtube-nocookie.com', 'https://player.vimeo.com', 'https://player.twitch.tv', 'https://clips.twitch.tv']);

function allowedFrom(permission: string, url: string | undefined) {
  if (fromApp(url)) return allowedPermissions.has(permission);
  if (permission !== 'fullscreen' || !url) return false;
  try {
    return playerOrigins.has(new URL(url).origin);
  } catch {
    return false;
  }
}

function secureSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => callback(allowedFrom(permission, details.requestingUrl)));
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin) => allowedFrom(permission, requestingOrigin));
  handleDisplayMedia(ses, fromApp, () => win);
  // A security key holding several Sisoda passkeys: without a listener Electron cancels the sign-in.
  ses.on('select-webauthn-account', (_event, details, callback) => {
    const { accounts } = details;
    if (!win || !fromApp(details.frame?.url) || accounts.length === 0) return callback();
    if (accounts.length === 1) return callback(accounts[0]!.credentialId);
    const t = strings();
    dialog
      .showMessageBox(win, {
        type: 'question',
        message: t.passkeyPick,
        buttons: [...accounts.map((a) => a.name ?? a.displayName ?? a.credentialId.slice(0, 8)), t.pickerCancel],
        cancelId: accounts.length,
      })
      .then(({ response }) => callback(accounts[response]?.credentialId))
      .catch((err: unknown) => {
        console.error('Passkey account picker failed', err);
        callback();
      });
  });
}

function fromMainWindow(event: IpcMainEvent | IpcMainInvokeEvent) {
  return win !== null && event.sender === win.webContents && fromApp(event.senderFrame?.url);
}

const hexColor = /^#[0-9a-f]{6}$/i;

function setTitleBarColors(colors: unknown) {
  const { theme, background, symbol } = (colors ?? {}) as Partial<TitleBarColors>;
  if ((theme !== 'dark' && theme !== 'light') || !hexColor.test(background ?? '') || !hexColor.test(symbol ?? '')) return;
  const titleBar = { background: background!, symbol: symbol! };
  if (settings.theme === theme && settings.titleBar?.background === titleBar.background && settings.titleBar.symbol === titleBar.symbol) return;
  saveSettings({ theme, titleBar });
  if (!isMac) win?.setTitleBarOverlay({ color: titleBar.background, symbolColor: titleBar.symbol, height: titleBarHeight });
}

function applySettings(change: unknown): DesktopSettings {
  const { launchAtLogin: login, startHidden, closeToTray, hardwareAcceleration, overlay } = (change ?? {}) as DesktopSettingsChange;
  if (typeof login === 'boolean' && process.platform !== 'linux') app.setLoginItemSettings({ openAtLogin: login, args: loginArgs });
  saveSettings({
    ...(typeof startHidden === 'boolean' ? { startHidden } : {}),
    ...(typeof closeToTray === 'boolean' ? { closeToTray } : {}),
    ...(typeof hardwareAcceleration === 'boolean' ? { hardwareAcceleration } : {}),
    ...(typeof overlay === 'boolean' ? { overlay } : {}),
  });
  if (typeof overlay === 'boolean') applyOverlaySetting();
  return desktopSettings();
}

// The channels the page listens to; process and Spotify polling run only while something reads them.
let watchedChannels = new Set<string>();

function applyWatches() {
  const send = (channel: string, value: unknown) => {
    if (win && fromApp(win.webContents.getURL())) win.webContents.send(channel, value);
  };
  if (watchedChannels.has('games:changed') || watchedChannels.has('streaming:changed')) startGameDetection((name) => send('games:changed', name));
  else stopGameDetection();
  if (settings.showSpotify !== false && watchedChannels.has('spotify:changed')) startSpotifyDetection((playing) => send('spotify:changed', playing));
  else stopSpotifyDetection();
}

function registerIpc() {
  const guard = (event: IpcMainEvent | IpcMainInvokeEvent) => {
    if (!fromMainWindow(event)) throw new Error('Only the Sisoda window may call this');
  };
  ipcMain.on('desktop:version', (event) => {
    event.returnValue = app.getVersion();
  });
  ipcMain.on('desktop:focus', (event) => {
    if (fromMainWindow(event)) showWindow();
  });
  ipcMain.on('desktop:ready', (event) => {
    if (fromMainWindow(event)) removeStartView();
  });
  ipcMain.on('desktop:title-bar', (event, colors: unknown) => {
    if (fromMainWindow(event)) setTitleBarColors(colors);
  });
  ipcMain.on('desktop:language', (event, language: unknown) => {
    if (!fromMainWindow(event) || (language !== 'tr' && language !== 'en') || language === settings.language) return;
    saveSettings({ language });
    buildMenu();
    buildTrayMenu();
  });
  ipcMain.on('desktop:relaunch', (event) => {
    if (!fromMainWindow(event)) return;
    app.relaunch();
    app.quit();
  });
  ipcMain.handle('settings:get', (event) => {
    guard(event);
    return desktopSettings();
  });
  ipcMain.handle('settings:update', (event, change: unknown) => {
    guard(event);
    return applySettings(change);
  });
  ipcMain.handle('ptt:set-key', (event, code: unknown) => {
    guard(event);
    if (code !== null && (typeof code !== 'string' || code.length > 32)) throw new Error('Invalid key code');
    return setPushToTalkKey(code);
  });
  ipcMain.handle('ptt:state', (event) => {
    guard(event);
    return pushToTalkState();
  });
  ipcMain.on('ptt:open-accessibility', (event) => {
    if (fromMainWindow(event) && isMac) void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
  });
  ipcMain.handle('update:state', (event) => {
    guard(event);
    return updateState();
  });
  ipcMain.handle('update:check', (event) => {
    guard(event);
    return checkForUpdates();
  });
  ipcMain.on('update:install', (event) => {
    if (fromMainWindow(event)) installUpdate();
  });
  ipcMain.on('overlay:set', (event, state: unknown) => {
    if (fromMainWindow(event)) setOverlayState(parseOverlayState(state, appOrigin));
  });
  ipcMain.handle('streaming:state', (event) => {
    guard(event);
    return streamingAppRunning();
  });
  onStreamingApp((running) => {
    if (win && fromApp(win.webContents.getURL())) win.webContents.send('streaming:changed', running);
  });
  ipcMain.handle('games:state', (event) => {
    guard(event);
    return gameState();
  });
  ipcMain.handle('games:processes', (event) => {
    guard(event);
    return runningProcesses();
  });
  ipcMain.handle('games:set-custom', (event, games: unknown) => {
    guard(event);
    return setCustomGames(games);
  });
  ipcMain.on('desktop:watch', (event, channels: unknown) => {
    if (!fromMainWindow(event) || !Array.isArray(channels)) return;
    watchedChannels = new Set(channels.filter((c): c is string => typeof c === 'string'));
    applyWatches();
  });
  const spotifyState = (): SpotifyState => ({ enabled: settings.showSpotify !== false, current: spotifyNowPlaying() });
  ipcMain.handle('spotify:state', (event) => {
    guard(event);
    return spotifyState();
  });
  ipcMain.handle('spotify:set-enabled', (event, enabled: unknown) => {
    guard(event);
    if (typeof enabled !== 'boolean') throw new Error('Invalid value');
    saveSettings({ showSpotify: enabled });
    applyWatches();
    return spotifyState();
  });
  onPushToTalk((pressed) => {
    if (win && fromApp(win.webContents.getURL())) win.webContents.send('ptt:changed', pressed);
  });
  onUpdateState((state) => {
    if (win && fromApp(win.webContents.getURL())) win.webContents.send('update:changed', state);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  loadSettings();
  // Read once: switching it takes a restart.
  hardwareAccelerationActive = settings.hardwareAcceleration;
  if (!hardwareAccelerationActive) app.disableHardwareAcceleration();
  pendingPath = process.argv.map(deepLinkPath).find((p) => p !== null) ?? null;

  app.on('second-instance', (_e, argv) => {
    handleArgv(argv);
    showWindow();
  });
  app.on('open-url', (e, url) => {
    e.preventDefault();
    const target = deepLinkPath(url);
    if (target) openPath(target);
  });
  app.on('certificate-error', (e, _contents, url, _error, _cert, callback) => {
    if (trustLocalhostCerts && new URL(url).hostname === 'localhost') {
      e.preventDefault();
      callback(true);
    } else callback(false);
  });
  const connectWindows = new WeakSet<Electron.WebContents>();
  app.on('web-contents-created', (_e, contents) => {
    // The account-connection popup signs in at Spotify, GitHub or Steam and returns to the app,
    // sharing the app's session so the callback is signed in.
    const signInStep = (url: string) => connectWindows.has(contents) && url.startsWith('https://');
    contents.on('will-navigate', (event, url) => {
      if (fromApp(url) || signInStep(url)) return;
      event.preventDefault();
      openExternal(url);
    });
    contents.on('will-redirect', (event, url) => {
      if (event.isMainFrame && !fromApp(url) && !signInStep(url)) event.preventDefault();
    });
    contents.on('did-create-window', (child, { frameName }) => {
      if (frameName === 'sisoda-connect') connectWindows.add(child.webContents);
    });
    // The web app's "open in a new window" for a stream: a blank page it fills itself, as a child window.
    contents.setWindowOpenHandler(({ url, frameName }) => {
      if (contents === win?.webContents && (url === '' || url === 'about:blank') && frameName.startsWith('sisoda-stream-')) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: { width: 960, height: 540, minWidth: 320, minHeight: 180, backgroundColor: '#000000', autoHideMenuBar: true },
        };
      }
      if (contents === win?.webContents && (url === '' || url === 'about:blank') && frameName === 'sisoda-connect') {
        return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 720, autoHideMenuBar: true } };
      }
      openExternal(url);
      return { action: 'deny' };
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('context-menu', (_event, params) => contextMenu(contents, params));
  });
  app.on('activate', showWindow);
  app.on('browser-window-focus', retryPushToTalk);
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    stopPushToTalk();
    closeOverlay();
    stopGameDetection();
    stopSpotifyDetection();
  });

  void app.whenReady().then(() => {
    if (app.isPackaged) app.setAsDefaultProtocolClient('sisoda');
    app.setAboutPanelOptions({ applicationName: 'Sisoda', applicationVersion: app.getVersion(), copyright: 'Sisoda' });
    secureSession();
    registerIpc();
    buildMenu();
    createWindow();
    createTray();
    startUpdateChecks();
    applyOverlaySetting();
  });
}
