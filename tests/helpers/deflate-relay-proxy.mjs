// Forwards a browser relay connection unchanged to a local Nostr relay, but
// negotiates permessage-deflate with the browser as many public relays do.
import http from 'node:http';
import WebSocket, {WebSocketServer} from 'ws';

const [port, target] = process.argv.slice(2);
const server = http.createServer((request, response) => response.writeHead(404).end());
const sockets = new WebSocketServer({server, path: '/ws', perMessageDeflate: {serverNoContextTakeover: true}, maxPayload: 1 << 20});
sockets.on('connection', (client, request) => {
  const upstream = new WebSocket(target, {perMessageDeflate: false, headers: request.headers.origin ? {origin: request.headers.origin} : {}});
  const pending = [];
  const end = () => { client.terminate(); upstream.terminate(); };
  client.on('message', (data, binary) => upstream.readyState === WebSocket.OPEN ? upstream.send(data, {binary}) : pending.push([data, binary]));
  upstream.on('open', () => { for (const [data, binary] of pending) upstream.send(data, {binary}); pending.length = 0; });
  upstream.on('message', (data, binary) => client.send(data, {binary}));
  client.on('close', end); upstream.on('close', end);
  client.on('error', end); upstream.on('error', end);
});
server.listen(Number(port), '127.0.0.1');
