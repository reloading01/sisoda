// Renderer of resources/picker.html; a plain script, the preload provides window.picker.
declare const picker: import('./api').PickerApi;

type Kind = import('./api').PickerSource['kind'];

function byId<T extends HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

void picker.init().then((init) => {
  const t = init.strings;
  document.documentElement.lang = init.lang;
  document.documentElement.dataset.theme = init.theme;
  document.body.dataset.platform = init.platform;
  document.title = t.pickerTitle;
  byId('title').textContent = t.pickerTitle;

  const grid = byId<HTMLDivElement>('sources');
  const share = byId<HTMLButtonElement>('share');
  const audioInput = byId<HTMLInputElement>('audio-input');
  const tabs: Record<Kind, HTMLButtonElement> = { screen: byId('tab-screen'), window: byId('tab-window') };
  let selected: string | null = null;

  tabs.screen.textContent = t.pickerScreens;
  tabs.window.textContent = t.pickerWindows;
  byId('cancel').textContent = t.pickerCancel;
  share.textContent = t.pickerShare;
  byId('empty').textContent = t.pickerEmpty;
  byId('denied-text').textContent = t.pickerDenied;
  byId('open-settings').textContent = t.pickerOpenSettings;
  byId('audio-label').textContent = t.pickerAudio;
  if (init.audio) {
    byId('audio').hidden = false;
    audioInput.checked = init.audio.checked;
  }

  const finish = (id: string | null) => picker.choose(id === null ? null : { id, audio: audioInput.checked });

  function select(id: string) {
    selected = id;
    share.disabled = false;
    for (const tile of grid.children) tile.setAttribute('aria-selected', String((tile as HTMLElement).dataset.id === id));
  }

  function show(kind: Kind) {
    for (const [k, tab] of Object.entries(tabs)) tab.setAttribute('aria-selected', String(k === kind));
    grid.replaceChildren();
    selected = null;
    share.disabled = true;
    const sources = init.sources.filter((s) => s.kind === kind);
    for (const source of sources) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'source';
      tile.setAttribute('role', 'option');
      tile.setAttribute('aria-selected', 'false');
      tile.dataset.id = source.id;
      const thumb = document.createElement('span');
      thumb.className = 'thumb';
      if (source.thumbnail) {
        const img = document.createElement('img');
        img.src = source.thumbnail;
        img.alt = '';
        thumb.append(img);
      }
      const label = document.createElement('span');
      label.className = 'label';
      if (source.icon) {
        const icon = document.createElement('img');
        icon.src = source.icon;
        icon.alt = '';
        label.append(icon);
      }
      const name = document.createElement('span');
      name.textContent = source.name;
      label.append(name);
      tile.append(thumb, label);
      tile.addEventListener('click', () => select(source.id));
      tile.addEventListener('dblclick', () => finish(source.id));
      grid.append(tile);
    }
    byId('empty').hidden = sources.length > 0 || init.screenAccessDenied;
    if (kind === 'screen' && sources.length === 1) select(sources[0]!.id);
    (grid.firstElementChild as HTMLElement | null)?.focus();
  }

  tabs.screen.addEventListener('click', () => show('screen'));
  tabs.window.addEventListener('click', () => show('window'));
  byId('cancel').addEventListener('click', () => finish(null));
  share.addEventListener('click', () => finish(selected));
  byId('open-settings').addEventListener('click', () => picker.openScreenSettings());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') finish(null);
    else if (e.key === 'Enter' && e.target instanceof HTMLElement && e.target.classList.contains('source')) {
      e.preventDefault();
      finish(e.target.dataset.id ?? null);
    }
  });

  byId('denied').hidden = !init.screenAccessDenied;
  show('screen');
});
