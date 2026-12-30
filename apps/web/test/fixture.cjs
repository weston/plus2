// Build a fresh web app outside the developer's .next directory. Neither
// service loads the project's .env files or uses a persistent database.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { cpSync, mkdtempSync, rmSync } = require('node:fs');
const { createServer } = require('node:net');
const { join, resolve } = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

const root = resolve(__dirname, '../../..');
const next = require.resolve('next/dist/bin/next');
const host = '127.0.0.1';

async function listen() {
  const server = createServer();
  server.listen(0, host);
  await once(server, 'listening');
  return server;
}

async function fixture(t) {
  const cwd = mkdtempSync(join(root, '.plus2-test-'));
  const children = [];
  const reservations = [];
  let browser;
  t.after(async () => {
    for (const server of reservations) if (server.listening) server.close();
    if (browser) await browser.close().catch(() => {});
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const stopped = once(child, 'exit');
      child.kill();
      const timeout = setTimeout(() => child.kill('SIGKILL'), 3000);
      await stopped;
      clearTimeout(timeout);
    }));
    rmSync(cwd, { recursive: true, force: true });
  });

  for (const entry of ['public', 'src', 'next-env.d.ts', 'next.config.js', 'package.json',
      'postcss.config.js', 'tailwind.config.js', 'tsconfig.json']) {
    cpSync(join(__dirname, '..', entry), join(cwd, entry), { recursive: true });
  }
  reservations.push(await listen(), await listen());
  const [webPort, apiPort] = reservations.map(server => server.address().port);
  const origin = 'http://' + host + ':' + webPort;
  const api = 'http://' + host + ':' + apiPort;
  const env = {
    PATH: process.env.PATH, HOME: cwd, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_PUBLIC_API_URL: api + '/api', NEXT_PUBLIC_SOCKET_URL: api,
  };
  function launch(args, extra = {}) {
    const child = spawn(process.execPath, args, {
      cwd, env: { ...env, ...extra }, stdio: ['ignore', 'inherit', 'inherit'],
    });
    children.push(child);
    return child;
  }
  const build = launch([next, 'build']);
  const [exit] = await once(build, 'exit');
  if (exit !== 0) throw Error('Web build failed');

  for (const server of reservations) server.close();
  const server = launch([join(root, 'apps/api/dist/main.js')], {
    BIND_HOST: host, PORT: String(apiPort), CORS_ORIGIN: origin, WEB_URL: origin,
    JWT_SECRET: randomUUID(), JWT_REFRESH_SECRET: randomUUID(),
    DB_TYPE: 'sqlite', DB_DATABASE: ':memory:',
  });
  const web = launch([next, 'start', '-H', host, '-p', String(webPort)]);
  async function ready(proc, url) {
    const deadline = Date.now() + 20000;
    while (proc.exitCode === null && Date.now() < deadline) {
      const res = await fetch(url, {signal: AbortSignal.timeout(1500)}).catch(() => null);
      if (res?.ok) return;
      await wait(100);
    }
    throw Error('Failed to start ' + url);
  }
  await Promise.all([ready(server, api + '/health'), ready(web, origin)]);
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL || undefined,
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows'],
  });

  async function account(username) {
    const response = await fetch(api + '/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({username, email: username + '@example.com', password: randomUUID()}),
    });
    if (!response.ok) throw Error('Registration returned ' + response.status);
    return response.json();
  }

  async function pageFor(test, account, path = '/dashboard', viewport = {width: 390, height: 844}) {
    const context = await browser.newContext({viewport});
    test.after(() => context.close());
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return [origin, api].includes(url.origin) ? route.continue() : route.abort();
    });
    if (account) await context.addInitScript(({ origin, account }) => {
      if (location.origin !== origin || sessionStorage.getItem('fixture')) return;
      localStorage.setItem('plus2-auth', JSON.stringify({ state: account, version: 0 }));
      sessionStorage.setItem('fixture', '1');
    }, {origin, account});

    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', error => errors.push(error));
    test.after(() => { if (errors.length) throw errors[0]; });
    // Observe real Socket.IO delivery, including frames received during a reload.
    const events = [];
    page.on('websocket', socket => socket.on('framereceived', ({payload}) => {
      const match = /^42\/game,(\[.*\])$/.exec(payload.toString());
      if (match) {
        const [name, data] = JSON.parse(match[1]);
        events.push({name, data});
      }
    }));
    page.mark = () => events.length;
    page.received = async (name, from = 0, timeout = 9000) => {
      const until = Date.now() + timeout;
      do {
        const event = events.slice(from).find(e => e.name === name);
        if (event) return event.data;
        await wait(30);
      } while (Date.now() < until);
      throw Error('Missing ' + name + '. Received ' + events.slice(from).map(e => e.name).join(', '));
    };
    await page.goto(origin + path);
    return page;
  }
  return {pageFor, account, origin};
}

module.exports = { fixture };
