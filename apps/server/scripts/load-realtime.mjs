#!/usr/bin/env node
/**
 * M7 realtime load / reconnect / soak test (docs/reviews/2026-12-09-m7-load-test.md).
 *
 * Starts the BUILT server (dist/main.js) on its own port against the local dev database,
 * creates Quick Timer Shows, connects many Speaker Boards (each as its own client address via
 * CF-Connecting-IP, like real clients behind the Cloudflare Tunnel), then measures:
 *   1. connect: time until every Board has its first authoritative snapshot;
 *   2. fan-out: command -> every Board receives the new revision (latency distribution);
 *   3. restart: server killed and restarted; time until every Board is back on the latest
 *      revision (reconnect storm, rejected handshakes);
 *   4. soak: commands every few seconds for SOAK_S seconds, server memory sampled.
 *
 * Usage (from the repository root, after `pnpm build` and `pnpm db:up`):
 *   node apps/server/scripts/load-realtime.mjs
 *   SHOWS=20 BOARDS=25 ROUNDS=20 SOAK_S=600 node apps/server/scripts/load-realtime.mjs
 *
 * Writes only Quick Timer Shows to the dev database (they expire like any anonymous Show).
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const SHOWS = Number(process.env.SHOWS ?? 10);
const BOARDS = Number(process.env.BOARDS ?? 20);
const ROUNDS = Number(process.env.ROUNDS ?? 10);
const SOAK_S = Number(process.env.SOAK_S ?? 60);
const PORT = Number(process.env.LOAD_PORT ?? 4300);
const BASE = `http://127.0.0.1:${String(PORT)}`;
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://klockr:klockr@localhost:54329/klockr_dev';
const entry = fileURLToPath(new URL('../dist/main.js', import.meta.url));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const ip = (n) => `198.18.${String(Math.floor(n / 250))}.${String((n % 250) + 1)}`;

function stats(values) {
  if (values.length === 0) return { n: 0 };
  const s = [...values].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const r = (v) => Math.round(v * 10) / 10;
  return { n: s.length, p50: r(q(0.5)), p95: r(q(0.95)), p99: r(q(0.99)), max: r(s.at(-1)) };
}

// --- server process ---------------------------------------------------------------------
let child = null;
async function startServer() {
  child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SERVER_PORT: String(PORT),
      SERVER_HOST: '127.0.0.1',
      LOG_LEVEL: 'error',
      MIGRATE_ON_START: 'true',
      KLOCKR_PUBLIC_URL: 'http://localhost:3000',
      DATABASE_URL,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${BASE}/health/ready`)).ok) return;
    } catch {
      // not listening yet
    }
    await sleep(50);
  }
  throw new Error('server did not become ready');
}
async function stopServer() {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  await exited;
}
const rssMb = () =>
  child?.pid
    ? Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)])) / 1024)
    : null;

// --- HTTP helpers ---------------------------------------------------------------------------
async function createShow(n) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip(n) };
  const res = await fetch(`${BASE}/api/v1/shows`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ durationMs: 30 * 60_000 }),
  });
  if (res.status !== 201) throw new Error(`create show: ${String(res.status)}`);
  const body = await res.json();
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const state = await (
    await fetch(`${BASE}/api/v1/shows/${body.showId}/state`, { headers: { cookie } })
  ).json();
  return {
    showId: body.showId,
    token: body.boardShareToken,
    cookie,
    itemId: state.queues[0].items[0].id,
    revision: 0,
    clientIp: ip(n),
  };
}

async function command(show, type) {
  const res = await fetch(`${BASE}/api/v1/shows/${show.showId}/commands`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: show.cookie,
      'cf-connecting-ip': show.clientIp,
    },
    body: JSON.stringify({ commandId: randomUUID(), type, payload: { queueItemId: show.itemId } }),
  });
  if (!res.ok) throw new Error(`${type}: ${String(res.status)} ${await res.text()}`);
  show.revision += 1;
}

// --- Boards ---------------------------------------------------------------------------------
const boards = [];
let rejected = 0;
function connectBoard(show, n) {
  const board = { show, revision: -1, waiters: [], snapshots: 0 };
  board.socket = io(BASE, {
    path: '/realtime/',
    auth: { role: 'board', boardShareToken: show.token },
    // Same client behaviour as apps/web/lib/use-realtime.ts.
    transports: ['websocket'],
    reconnectionDelay: 500,
    reconnectionDelayMax: 3_000,
    extraHeaders: { 'cf-connecting-ip': ip(10_000 + n) },
  });
  board.socket.on('board.snapshot', (snapshot) => {
    board.snapshots += 1;
    board.revision = snapshot.queues[0]?.timers[0]?.revision ?? board.revision;
    const at = now();
    board.waiters = board.waiters.filter((w) => {
      if (board.revision < w.revision) return true;
      w.resolve(at);
      return false;
    });
  });
  board.socket.on('connect_error', (error) => {
    if (error.message === 'rate_limited') rejected += 1;
  });
  boards.push(board);
  return board;
}
function revisionAt(board, revision, timeoutMs = 15_000) {
  if (board.revision >= revision) return Promise.resolve(now());
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve(null);
    }, timeoutMs);
    board.waiters.push({
      revision,
      resolve: (at) => {
        clearTimeout(timer);
        resolve(at);
      },
    });
  });
}

// --- run --------------------------------------------------------------------------------------
const report = { config: { SHOWS, BOARDS, ROUNDS, SOAK_S }, node: process.version };
try {
  await startServer();
  report.rssStartMb = rssMb();

  const shows = [];
  for (let i = 0; i < SHOWS; i++) shows.push(await createShow(i));

  // 1. connect
  let t0 = now();
  const connected = [];
  shows.forEach((show, s) => {
    for (let b = 0; b < BOARDS; b++)
      connected.push(revisionAt(connectBoard(show, s * BOARDS + b), 0));
  });
  const connectTimes = (await Promise.all(connected)).map((at) => (at === null ? null : at - t0));
  report.connect = {
    boards: boards.length,
    missing: connectTimes.filter((t) => t === null).length,
    ms: stats(connectTimes.filter((t) => t !== null)),
    rejected,
  };
  report.rssConnectedMb = rssMb();

  // 2. fan-out: every Show issues ROUNDS commands; per command, latency to each of its Boards.
  const fanout = [];
  let missed = 0;
  const cycle = ['timer.start', 'timer.pause', 'timer.resume'];
  await Promise.all(
    shows.map(async (show) => {
      for (let r = 0; r < ROUNDS; r++) {
        const type = r === 0 ? 'timer.start' : cycle[1 + ((r - 1) % 2)];
        const mine = boards.filter((b) => b.show === show);
        const start = now();
        const arrivals = mine.map((b) => revisionAt(b, show.revision + 1, 5_000));
        await command(show, type);
        for (const at of await Promise.all(arrivals)) {
          if (at === null) missed += 1;
          else fanout.push(at - start);
        }
      }
    }),
  );
  report.fanout = { commands: SHOWS * ROUNDS, deliveries: stats(fanout), missed };

  // 3. restart: kill the server, start it again, wait until every Board has the latest revision.
  rejected = 0;
  const before = boards.map((b) => b.snapshots);
  await stopServer();
  await sleep(1_000);
  t0 = now();
  await startServer();
  const readyMs = now() - t0;
  const back = await Promise.all(
    boards.map(async (b, i) => {
      const at = await revisionAt(b, b.show.revision, 30_000);
      // A fresh snapshot after reconnect, not the one from before the restart.
      while (b.snapshots === before[i] && now() - t0 < 30_000) await sleep(20);
      return at === null || b.snapshots === before[i] ? null : now() - t0;
    }),
  );
  report.restart = {
    serverReadyMs: Math.round(readyMs),
    allResyncedMs: Math.round(Math.max(...back.filter((t) => t !== null))),
    resyncMs: stats(back.filter((t) => t !== null)),
    notBack: back.filter((t) => t === null).length,
    rejectedHandshakes: rejected,
    stale: boards.filter((b) => b.revision !== b.show.revision).length,
  };

  // 4. soak: a command per Show every 5 s, memory sampled every 10 s.
  const rss = [rssMb()];
  const soakLatency = [];
  let soakMissed = 0;
  const end = now() + SOAK_S * 1000;
  let tick = 0;
  while (now() < end) {
    await Promise.all(
      shows.map(async (show) => {
        const mine = boards.filter((b) => b.show === show);
        const start = now();
        const arrivals = mine.map((b) => revisionAt(b, show.revision + 1, 5_000));
        await command(show, show.revision % 2 === 1 ? 'timer.pause' : 'timer.resume');
        for (const at of await Promise.all(arrivals)) {
          if (at === null) soakMissed += 1;
          else soakLatency.push(at - start);
        }
      }),
    );
    tick += 1;
    if (tick % 2 === 0) rss.push(rssMb());
    await sleep(5_000);
  }
  rss.push(rssMb());
  report.soak = {
    seconds: SOAK_S,
    deliveries: stats(soakLatency),
    missed: soakMissed,
    rssMb: { start: rss[0], max: Math.max(...rss), end: rss.at(-1) },
  };

  const system = await fetch(`${BASE}/health/ready`).then((r) => r.json());
  report.ready = system.checks;
} finally {
  for (const b of boards) b.socket.disconnect();
  await stopServer();
}

console.log(JSON.stringify(report, null, 2));
