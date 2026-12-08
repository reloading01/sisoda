// Renderer of resources/overlay.html; a plain script, the preload provides window.overlay.
declare const overlay: import('./api').OverlayApi;

const channel = document.getElementById('channel') as HTMLParagraphElement;
const list = document.getElementById('people') as HTMLUListElement;

// Text goes in with textContent only, so a name can never become markup.
overlay.onState((state) => {
  channel.textContent = state.channel;
  list.replaceChildren(
    ...state.people.map((person) => {
      const row = document.createElement('li');
      row.dataset.speaking = String(person.speaking);
      const avatar = document.createElement('span');
      avatar.className = 'avatar';
      if (person.avatarUrl) {
        const image = document.createElement('img');
        image.src = person.avatarUrl;
        image.alt = '';
        avatar.append(image);
      } else avatar.textContent = person.name.slice(0, 1).toUpperCase();
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = person.name;
      row.append(avatar, name);
      if (person.deafened || person.muted) {
        const state = document.createElement('span');
        state.className = person.deafened ? 'state deafened' : 'state muted';
        row.append(state);
      }
      return row;
    }),
  );
});
