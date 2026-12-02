// Windvale Rally relay: passes game messages between the two players of a race
// when their browsers can't connect to each other directly (for example, behind VPNs).
//
// Each race has a room, named by the code in the join link. The host and the friend each open a
// WebSocket to wss://<relay>/room/<code>?role=host (or role=guest). Whatever one side sends, the
// relay hands to the other side, unchanged. It also tells each side when the other arrives or leaves:
//   {"_":"room","peer":true|false}   sent on connecting: is the other player already here?
//   {"_":"peer","on":true|false}     the other player arrived / left
// Nothing is stored. A room exists only while someone is connected to it.
import { DurableObject } from 'cloudflare:workers';

// pages allowed to use this relay (browsers send their address in the Origin header)
const ALLOWED_ORIGIN = /^(https:\/\/banerjee-soumen\.github\.io|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const MAX_MESSAGE = 16384; // characters
const MAX_PER_SECOND = 100; // per player; the game sends about 31

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = /^\/room\/([a-z0-9]{4,12})$/.exec(url.pathname);
    if (!m) return new Response(url.pathname === '/' ? 'Windvale Rally relay' : 'Not found', { status: url.pathname === '/' ? 200 : 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!ALLOWED_ORIGIN.test(request.headers.get('Origin') || '')) return new Response('Forbidden', { status: 403 });
    const role = url.searchParams.get('role');
    if (role !== 'host' && role !== 'guest') return new Response('Bad role', { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(request);
  },
};

const send = (ws, text) => { try { ws.send(text); } catch (e) { /* already closed */ } };

export class Room extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.rate = new WeakMap(); }

  open(role, except) { return this.ctx.getWebSockets(role).filter((ws) => ws !== except && ws.readyState === 1); }

  async fetch(request) {
    const role = new URL(request.url).searchParams.get('role'), other = role === 'host' ? 'guest' : 'host';
    const [client, server] = Object.values(new WebSocketPair());
    const existing = this.open(role);
    if (role === 'guest' && existing.length) {
      // the race already has a friend: tell this one, then hang up
      server.accept(); server.close(4002, 'full');
      return new Response(null, { status: 101, webSocket: client });
    }
    for (const ws of existing) try { ws.close(4003, 'replaced'); } catch (e) { /* gone */ } // a host coming back replaces its old line
    this.ctx.acceptWebSocket(server, [role]);
    const others = this.open(other);
    send(server, JSON.stringify({ _: 'room', peer: others.length > 0 }));
    for (const ws of others) send(ws, JSON.stringify({ _: 'peer', on: true }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > MAX_MESSAGE || message === '{"_":"ka"}') return; // "ka" just keeps the line open
    const now = Date.now(); let r = this.rate.get(ws);
    if (!r || now - r.t >= 1000) { r = { t: now, n: 0 }; this.rate.set(ws, r); }
    if (++r.n > MAX_PER_SECOND) return;
    const [role] = this.ctx.getTags(ws);
    for (const o of this.open(role === 'host' ? 'guest' : 'host')) send(o, message);
  }

  webSocketClose(ws, code) { this.left(ws); try { ws.close(code >= 3000 && code < 5000 ? code : 1000, 'bye'); } catch (e) { /* gone */ } }
  webSocketError(ws) { this.left(ws); }

  left(ws) {
    const [role] = this.ctx.getTags(ws);
    if (this.open(role, ws).length) return; // a newer connection for the same player is still here
    for (const o of this.open(role === 'host' ? 'guest' : 'host')) send(o, JSON.stringify({ _: 'peer', on: false }));
  }
}
