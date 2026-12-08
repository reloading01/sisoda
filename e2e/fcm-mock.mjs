// Stands in for Google's OAuth token endpoint and FCM's HTTP v1 send API in the e2e stack. Keeps
// every message it was sent; tokens starting with "gone-" are answered as unregistered.
import { createServer } from 'node:http';

const sent = [];

const read = (req) =>
  new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => resolve(body));
  });

createServer(async (req, res) => {
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const body = await read(req);
  if (req.method === 'POST' && req.url === '/token') {
    const params = new URLSearchParams(body);
    if (params.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || !params.get('assertion')) return json(400, { error: 'invalid_grant' });
    return json(200, { access_token: 'e2e-fcm-access-token', expires_in: 3600 });
  }
  if (req.method === 'POST' && /^\/v1\/projects\/[^/]+\/messages:send$/.test(req.url ?? '')) {
    if (req.headers.authorization !== 'Bearer e2e-fcm-access-token') return json(401, { error: { status: 'UNAUTHENTICATED' } });
    const { message } = JSON.parse(body);
    if (message.token.startsWith('gone-')) return json(404, { error: { status: 'NOT_FOUND', message: 'Requested entity was not found.' } });
    sent.push(message);
    return json(200, { name: `projects/sisoda-e2e/messages/${sent.length}` });
  }
  if (req.method === 'GET' && req.url === '/_messages') return json(200, sent);
  json(404, { error: 'not found' });
}).listen(8080);
