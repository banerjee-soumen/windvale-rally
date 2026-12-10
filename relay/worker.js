// Windvale Rally relay: passes game messages between the host of a race and up to five friends
// when their browsers can't connect to each other directly (for example, behind VPNs).
//
// Each race has a room, named by the code in the join link. The host opens a WebSocket to
// wss://<relay>/room2/<code>?role=host, and each friend opens one with role=guest.
// The host is the hub: friends only talk to the host, and the host passes on what the others need.
//
// What the host receives:
//   #{"guests":[1,3]}        on connecting: the friends already in the room, by their number here
//   #{"join":2} / #{"leave":2}  a friend arrived / left
//   2|<message>              a message from friend 2, passed on unchanged
// What the host sends:
//   2|<message>              to friend 2 only
//   *|<message>              to every friend
// What a friend receives:
//   #{"you":2,"host":true}   on connecting: its number here, and whether the host is in the room
//   #{"host":true|false}     the host arrived / left
//   <message>                a message from the host, unchanged
//   ~3|<message>             a message from friend 3, passed straight on (see *| and +| below)
// What a friend sends:
//   <message>                to the host
//   *|<message>              to the host and, straight from here, to every other friend (its car, 30 times a second:
//                            the other friends get it without waiting for the host's page to pass it on)
//   +|<message>              to every other friend only
// "ka" from anyone just keeps the line open. Nothing is stored. A room exists only while someone is connected to it.
//
// Rooms that last, for a link that always works: /room3/<code>?role=auto&id=<player id>. The same, except that nobody
// picks a role: the first one in hosts and the others are friends, and if the host leaves, the next one in hosts.
// The first message says which role each got: #{"role":"host","guests":[1,3]} or #{"role":"guest","you":2,"host":false}.
// A host about to reload its page (to take everyone to another track) first sends "hold": for 25 s its place is kept for
// its player id (the one thing stored), so it hosts again when it comes back, and friends who arrive meanwhile wait for it.
// A friend may also get a direct line to the host's page (set up through this room). The host then sends "quiet 2": its
// messages to everyone (*|) skip friend 2, which gets them the direct way; "loud 2" undoes that if the direct line drops.
// Messages to friend 2 by number (2|...) still come. Only the host says this, so the host and the relay always agree on
// which friends it serves directly.
import { DurableObject } from 'cloudflare:workers';

// pages allowed to use this relay (browsers send their address in the Origin header)
const ALLOWED_ORIGIN = /^(https:\/\/banerjee-soumen\.github\.io|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const MAX_MESSAGE = 16384; // characters
const MAX_GUESTS = 5;
const MAX_PER_SECOND = { host: 200, guest: 100 }; // the game sends about 31 a second each way
const HOLD_MS = 25000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = /^\/room([23])\/([a-z0-9]{4,12})$/.exec(url.pathname);
    if (!m) return new Response(url.pathname === '/' ? 'Windvale Rally relay' : 'Not found', { status: url.pathname === '/' ? 200 : 404 });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!ALLOWED_ORIGIN.test(request.headers.get('Origin') || '')) return new Response('Forbidden', { status: 403 });
    const role = url.searchParams.get('role'), pid = url.searchParams.get('id') || '';
    if (m[1] === '2' ? role !== 'host' && role !== 'guest' : role !== 'auto') return new Response('Bad role', { status: 400 });
    if (pid && !/^[a-z0-9]{6,24}$/.test(pid)) return new Response('Bad id', { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(`v${m[1]}:${m[2]}`)).fetch(request);
  },
};

const send = (ws, text) => { try { ws.send(text); } catch (e) { /* already closed */ } };
const ctl = (obj) => '#' + JSON.stringify(obj);

export class Room extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.rate = new WeakMap(); }

  open(tag, except) { return this.ctx.getWebSockets(tag).filter((ws) => ws !== except && ws.readyState === 1); }
  info(ws) { return ws.deserializeAttachment() || {}; }
  guests(except) { return this.open('guest', except); }

  async fetch(request) {
    const q = new URL(request.url).searchParams, pid = q.get('id') || '', auto = q.get('role') === 'auto';
    let role = q.get('role');
    if (auto) { // a lasting room: host if nobody is hosting (or it's the host's own page, reloaded), unless the place is held for another
      const hosts = this.open('host');
      if (hosts.length) role = pid && hosts.every((h) => this.info(h).pid === pid) ? 'host' : 'guest';
      else { const hold = await this.ctx.storage.get('hold'); role = hold && hold.until > Date.now() && hold.id !== pid ? 'guest' : 'host'; }
    }
    const [client, server] = Object.values(new WebSocketPair());
    if (role === 'host') {
      for (const ws of this.open('host')) try { ws.close(4003, 'replaced'); } catch (e) { /* gone */ } // a host coming back replaces its old line
      this.ctx.acceptWebSocket(server, ['host']); server.serializeAttachment({ role: 'host', pid });
      if (auto) await this.ctx.storage.delete('hold');
      send(server, ctl({ role: 'host', guests: this.guests().map((g) => this.info(g).g) }));
      for (const g of this.guests()) send(g, ctl({ host: true }));
    } else {
      const taken = new Set(this.guests().map((g) => this.info(g).g));
      if (taken.size >= MAX_GUESTS) { server.accept(); server.close(4002, 'full'); return new Response(null, { status: 101, webSocket: client }); }
      let g = 1; while (taken.has(g)) g++;
      this.ctx.acceptWebSocket(server, ['guest']); server.serializeAttachment({ role: 'guest', g });
      const hosts = this.open('host');
      send(server, ctl({ role: 'guest', you: g, host: hosts.length > 0 }));
      for (const h of hosts) send(h, ctl({ join: g }));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > MAX_MESSAGE || message === 'ka') return;
    const me = this.info(ws), now = Date.now(); let r = this.rate.get(ws);
    if (!r || now - r.t >= 1000) { r = { t: now, n: 0 }; this.rate.set(ws, r); }
    if (++r.n > MAX_PER_SECOND[me.role === 'host' ? 'host' : 'guest']) return;
    if (message === 'hold') { if (me.role === 'host') this.ctx.storage.put('hold', { id: me.pid || '', until: Date.now() + HOLD_MS }); return; }
    if (me.role === 'host' && /^(quiet|loud) \d$/.test(message)) {
      const n = message.slice(-1) | 0, quiet = message[0] === 'q';
      for (const g of this.guests()) { const gi = this.info(g); if (gi.g === n) { gi.quiet = quiet; g.serializeAttachment(gi); } }
      return;
    }
    if (me.role === 'guest') {
      const fan = message[1] === '|' && (message[0] === '*' || message[0] === '+'), body = fan ? message.slice(2) : message;
      if (message[0] !== '+' || !fan) for (const h of this.open('host')) send(h, `${me.g}|${body}`);
      if (fan) for (const g of this.guests(ws)) send(g, `~${me.g}|${body}`);
      return;
    }
    const bar = message.indexOf('|'); if (bar < 1) return;
    const to = message.slice(0, bar), body = message.slice(bar + 1);
    for (const g of this.guests()) { const gi = this.info(g); if (to === '*' ? !gi.quiet : String(gi.g) === to) send(g, body); }
  }

  webSocketClose(ws, code) { this.left(ws); try { ws.close(code >= 3000 && code < 5000 ? code : 1000, 'bye'); } catch (e) { /* gone */ } }
  webSocketError(ws) { this.left(ws); }

  left(ws) {
    const me = this.info(ws);
    if (me.role === 'host') { if (!this.open('host', ws).length) for (const g of this.guests()) send(g, ctl({ host: false })); }
    else if (me.role === 'guest') for (const h of this.open('host')) send(h, ctl({ leave: me.g }));
  }
}
