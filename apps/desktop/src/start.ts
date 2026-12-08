// Renderer of resources/start.html; a plain script, the preload provides window.start.
declare const start: import('./api').StartApi;

void start.init().then((init) => {
  const t = init.strings;
  document.documentElement.lang = init.lang;
  document.documentElement.dataset.theme = init.theme;

  const byId = (id: string) => document.getElementById(id)!;
  const offline = byId('offline');
  const connecting = byId('connecting');
  const countdown = byId('countdown');
  const retry = byId('retry') as HTMLButtonElement;
  connecting.textContent = t.connecting;
  byId('offline-title').textContent = t.offlineTitle;
  byId('offline-body').textContent = t.offlineBody;
  retry.textContent = t.retry;
  retry.addEventListener('click', () => start.retry());

  let timer: number | undefined;

  function show(state: import('./api').StartState) {
    window.clearInterval(timer);
    document.body.dataset.state = state.kind;
    offline.hidden = state.kind !== 'offline';
    connecting.hidden = state.kind !== 'loading';
    if (state.kind !== 'offline') return;
    const due = Date.now() + state.retryInMs;
    const tick = () => {
      countdown.textContent = t.retryIn.replace('{{n}}', String(Math.max(1, Math.ceil((due - Date.now()) / 1000))));
    };
    tick();
    timer = window.setInterval(tick, 250);
    retry.focus();
  }

  show(init.state);
  start.onState(show);
  start.onLeave(() => document.body.classList.add('leaving'));
});
