// Stands in for ws.audioscrobbler.com in the e2e stack: "Sisler" is listening, "Sessiz" listened
// earlier and is idle now, "Gizli" hides their listening, anyone else does not exist.
import { createServer } from 'node:http';

const users = {
  sisler: {
    name: 'Sisler',
    tracks: [
      {
        name: 'Gülpembe',
        artist: { mbid: '', '#text': 'Barış Manço' },
        album: { mbid: '', '#text': 'Sözüm Meclisten Dışarı' },
        url: 'https://www.last.fm/music/Bar%C4%B1%C5%9F+Man%C3%A7o/_/G%C3%BClpembe',
        '@attr': { nowplaying: 'true' },
      },
      { name: 'Dönence', artist: { mbid: '', '#text': 'Barış Manço' }, album: { mbid: '', '#text': '' }, url: 'https://www.last.fm/music/x', date: { uts: '1' } },
    ],
  },
  sessiz: {
    name: 'Sessiz',
    tracks: { name: 'Dönence', artist: { mbid: '', '#text': 'Barış Manço' }, album: { mbid: '', '#text': '' }, url: 'https://www.last.fm/music/x', date: { uts: '1' } },
  },
  gizli: { name: 'Gizli', private: true },
};

createServer((req, res) => {
  const params = new URL(req.url ?? '/', 'http://mock').searchParams;
  const user = users[(params.get('user') ?? '').toLowerCase()];
  const send = (body) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (params.get('api_key') !== 'e2e-lastfm-key') return send({ error: 10, message: 'Invalid API key' });
  if (!user) return send({ error: 6, message: 'User not found' });
  if (params.get('method') === 'user.getInfo') return send({ user: { name: user.name, url: `https://www.last.fm/user/${user.name}` } });
  if (params.get('method') === 'user.getRecentTracks') {
    if (user.private) return send({ error: 17, message: 'Login: User required to be logged in' });
    return send({ recenttracks: { track: user.tracks, '@attr': { user: user.name } } });
  }
  send({ error: 3, message: 'Invalid Method' });
}).listen(8080);
