/**
 * Code & Blocks WordPress MCP – tenant isolation and privacy tests
 * Author: Code & Blocks by Marijan
 *
 * Starts the built server (dist/) with two fake WordPress sites belonging to
 * two customers and checks that neither customer (nor their AI) can reach the
 * other's data. Run: npm run build && npm test
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import crypto from 'node:crypto';
import { startMockWordPress } from './mock-wordpress.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4300 + Math.floor(Math.random() * 400);
const SERVER = `http://localhost:${PORT}`;
const ADMIN_PASSWORD = 'test-admin-password-123';
let proc;
let dataDir;
let wpA;
let wpB;
let internal;
let internalHits = 0;

/** Tiny browser: cookie jar + manual redirects. */
let browsers = 0;
function browser() {
  const jar = new Map();
  const ip = `203.0.113.${++browsers % 250}`; // own address, so the rate limits count per browser
  const store = (res) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';');
      const [k, v] = pair.split('=');
      if (/max-age=0|expires=thu, 01 jan 1970/i.test(c) || v === '') jar.delete(k.trim());
      else jar.set(k.trim(), v);
    }
  };
  const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  return {
    jar,
    async req(url, opts = {}) {
      const res = await fetch(url, { redirect: 'manual', ...opts, headers: { ...(opts.headers ?? {}), cookie: cookie(), 'x-forwarded-for': ip } });
      store(res);
      return res;
    },
    async form(url, data) {
      return this.req(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
    },
    async follow(url, max = 8) {
      let res = await this.req(url);
      for (let i = 0; i < max && res.status >= 300 && res.status < 400; i++) {
        url = new URL(res.headers.get('location'), url).href;
        res = await this.req(url);
      }
      return res;
    },
  };
}

const csrfOf = (html) => html.match(/name="csrf" value="([^"]+)"/)?.[1];

async function mcp(token, method, params = {}) {
  const res = await fetch(`${SERVER}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (res.status !== 200) return { status: res.status };
  return res.json();
}

const call = async (token, name, args = {}) => {
  const r = await mcp(token, 'tools/call', { name, arguments: args });
  return { text: r.result?.content?.[0]?.text ?? JSON.stringify(r), isError: Boolean(r.result?.isError), status: r.status };
};

// ---------- setup ----------
const owner = browser();
const ctx = { codes: {}, tokens: {}, ws: {}, sites: {} };

async function ownerCsrf() {
  const html = await (await owner.req(`${SERVER}/admin`)).text();
  return csrfOf(html);
}

async function connectWithCode(code, wp, user, password) {
  const b = browser();
  let res = await b.form(`${SERVER}/connect/start`, { site: wp.base, code, return: `${wp.base}/wp-admin/admin.php?page=cbmcp&tab=connection` });
  const html = await res.text();
  assert.equal(res.status, 200, html);
  const state = html.match(/name="state" value="([^"]+)"/)[1];
  res = await b.form(`${SERVER}/connect/confirm`, { state });
  assert.equal(res.status, 303);
  const authorize = new URL(res.headers.get('location'));
  const success = new URL(authorize.searchParams.get('success_url'));
  success.searchParams.set('user_login', user);
  success.searchParams.set('password', password);
  res = await b.req(success.href);
  return res;
}

async function customerPortal(wp) {
  const b = browser();
  const res = await b.follow(`${SERVER}/sso/start?site=${encodeURIComponent(wp.base)}&purpose=portal`);
  return { b, html: await res.text() };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbmcp-test-'));
  internal = http.createServer((_req, res) => {
    internalHits++;
    res.end('INTERNAL-SECRET');
  });
  await new Promise((r) => internal.listen(PORT + 3, '127.0.0.1', r));
  // "localhost" is a different host name than the sites' 127.0.0.1 – like an internal service
  wpA = await startMockWordPress({ port: PORT + 1, name: 'alpha', user: 'anna', password: 'aaaa bbbb cccc', serverUrl: SERVER, internalUrl: `http://localhost:${PORT + 3}` });
  wpB = await startMockWordPress({ port: PORT + 2, name: 'beta', user: 'bert', password: 'dddd eeee ffff', serverUrl: SERVER });
  proc = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', 'dist/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), PUBLIC_URL: SERVER, ADMIN_PASSWORD, DATA_DIR: dataDir, APPROVAL_WAIT_SECONDS: '1', MCP_TOKEN: '', WP_URL: '', ALLOW_PRIVATE_FETCH: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${SERVER}/health`)).ok) break;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  // operator login
  const res = await owner.form(`${SERVER}/admin/login`, { password: ADMIN_PASSWORD, next: '/admin' });
  assert.equal(res.status, 303, log);
  // two customers
  for (const [key, name] of [['a', 'Kunde Alpha'], ['b', 'Kunde Beta']]) {
    const html = await (await owner.form(`${SERVER}/admin/customers`, { csrf: await ownerCsrf(), name })).text();
    ctx.codes[key] = html.match(/<code id="code">([^<]+)<\/code>/)[1];
    ctx.ws[key] = html.match(/ID <code>([^<]+)<\/code>/)[1];
  }
  // each customer connects their site with their own code
  assert.equal((await connectWithCode(ctx.codes.a, wpA, 'anna', 'aaaa bbbb cccc')).status, 303);
  assert.equal((await connectWithCode(ctx.codes.b, wpB, 'bert', 'dddd eeee ffff')).status, 303);
  // each customer signs in with WordPress and creates a token for their AI
  for (const [key, wp] of [['a', wpA], ['b', wpB]]) {
    const { b, html } = await customerPortal(wp);
    const out = await (await b.form(`${SERVER}/admin/settings/token`, { csrf: csrfOf(html), label: `test-${key}`, days: '30' })).text();
    ctx.tokens[key] = out.match(/<code id="tok">([^<]+)<\/code>/)[1];
  }
  const listA = JSON.parse((await call(ctx.tokens.a, 'list_sites')).text);
  const listB = JSON.parse((await call(ctx.tokens.b, 'list_sites')).text);
  ctx.sites.a = listA.sites[0].id;
  ctx.sites.b = listB.sites[0].id;
});

after(() => {
  proc?.kill();
  internal?.close();
  wpA?.server.close();
  wpB?.server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ---------- tests ----------

test('connecting needs a confirmation in the same browser', async () => {
  // attacker starts with their own code, the victim's browser never confirmed
  const attacker = browser();
  const res = await attacker.form(`${SERVER}/connect/start`, { site: wpA.base, code: ctx.codes.a });
  const html = await res.text();
  assert.match(html, /Kunde Alpha/, 'confirmation page names the target account');
  const state = html.match(/name="state" value="([^"]+)"/)[1];
  const victim = browser();
  const r = await victim.form(`${SERVER}/connect/confirm`, { state });
  assert.equal(r.status, 400);
});

test('the plugin learns that the server stored the connection', async () => {
  assert.equal(wpA.state.link?.server, SERVER);
  assert.equal(wpA.state.link?.account, 'Kunde Alpha');
});

test('a connection that breaks off removes the password WordPress issued', async () => {
  const before = wpA.state.revoked;
  const b = browser();
  let res = await b.form(`${SERVER}/connect/start`, { site: wpA.base, code: ctx.codes.a });
  const state = (await res.text()).match(/name="state" value="([^"]+)"/)[1];
  res = await b.form(`${SERVER}/connect/confirm`, { state });
  const success = new URL(new URL(res.headers.get('location')).searchParams.get('success_url'));
  success.searchParams.set('user_login', 'anna');
  success.searchParams.set('password', 'aaaa bbbb cccc');
  // WordPress sends the password back to a different browser
  res = await browser().req(success.href);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /anderen Browser/);
  assert.equal(wpA.state.revoked, before + 1, 'issued password is revoked again');
});

test('operator can create a connection code for the own account', async () => {
  const html = await (await owner.form(`${SERVER}/admin/sites/code`, { csrf: await ownerCsrf() })).text();
  const code = html.match(/<code id="code">([^<]+)<\/code>/)?.[1];
  assert.ok(code, html.slice(0, 500));
  assert.match(html, /Verbinden/);
  const res = await browser().form(`${SERVER}/connect/start`, { site: wpB.base, code });
  assert.equal(res.status, 409, 'site of a customer cannot be pulled into the own account');
  const ok = await browser().form(`${SERVER}/connect/start`, { site: 'http://127.0.0.1:9', code });
  assert.notEqual(ok.status, 403, 'code is accepted');
});

test('a Cloudflare browser check is reported clearly', async () => {
  const r = await call(ctx.tokens.b, 'rest_request', { site: ctx.sites.b, path: '/wp/v2/cf-test' });
  assert.match(r.text, /Cloudflare blockiert den MCP-Server/);
  assert.doesNotMatch(r.text, /box-sizing/);
});

test('sign-in accepts the address in any common spelling', async () => {
  const host = wpA.base.replace('http://', '');
  for (const site of [wpA.base, `${wpA.base}/`, host, `${wpA.base}/wp-admin/`, `${wpA.base}/wp-login.php`, `${wpA.base}/kontakt/?x=1`]) {
    const html = await (await browser().follow(`${SERVER}/sso/start?site=${encodeURIComponent(site)}`)).text();
    assert.match(html, /<h1>Übersicht<\/h1>/, site);
  }
  const html = await (await browser().follow(`${SERVER}/sso/start?site=nicht-verbunden.example`)).text();
  assert.match(html, /nicht verbunden/);
});

test('sign-ins in two tabs do not break each other', async () => {
  const b = browser();
  const first = await b.req(`${SERVER}/sso/start?site=${encodeURIComponent(wpA.base)}`);
  await b.req(`${SERVER}/sso/start?site=${encodeURIComponent(wpB.base)}`);
  const html = await (await b.follow(first.headers.get('location'))).text();
  assert.match(html, /Kunde Alpha/);
  // a callback started in another browser is still refused
  const other = await browser().req(`${SERVER}/sso/start?site=${encodeURIComponent(wpA.base)}`);
  const wp = await fetch(other.headers.get('location'), { redirect: 'manual' });
  assert.equal((await b.req(wp.headers.get('location'))).status, 400);
});

test('a WordPress sign-in never silently replaces the operator session', async () => {
  const start = `${SERVER}/sso/start?site=${encodeURIComponent(wpA.base)}`;
  let html = await (await owner.follow(start)).text();
  assert.match(html, /als Betreiber angemeldet/);
  let res = await owner.form(`${SERVER}/admin/sso`, { as: 'owner' });
  assert.equal(res.headers.get('location'), `/admin/sites/${ctx.sites.a}`);
  html = await (await owner.req(`${SERVER}/admin`)).text();
  assert.match(html, /\/admin\/customers/, 'still the operator');
  assert.match(html, /Nur lesend/);
  await owner.form(`${SERVER}/admin/switch`, { csrf: await ownerCsrf(), ws: 'intern' });
  res = await owner.req(`${SERVER}/admin/sso`);
  assert.equal(res.status, 400, 'the sign-in works once');
  // choosing the customer account ends the operator session
  const b = browser();
  await b.form(`${SERVER}/admin/login`, { password: ADMIN_PASSWORD, next: '/admin' });
  const old = b.jar.get('cbmcp_admin') ?? [...b.jar.values()][0];
  await b.follow(start);
  await b.form(`${SERVER}/admin/sso`, { as: 'customer' });
  html = await (await b.req(`${SERVER}/admin`)).text();
  assert.doesNotMatch(html, /\/admin\/customers/);
  assert.ok(![...b.jar.values()].includes(old));
});

test('operator sees all customers with their sites, customers do not', async () => {
  const html = await (await owner.req(`${SERVER}/admin/all-sites`)).text();
  for (const x of ['Kunde Alpha', 'Kunde Beta', wpA.base, wpB.base]) assert.ok(html.includes(x), x);
  const st = await (await owner.req(`${SERVER}/admin/api/all-sites/${ctx.sites.b}/status`)).json();
  assert.equal(st.ok, true);
  const { b, html: portal } = await customerPortal(wpA);
  assert.doesNotMatch(portal, /all-sites/);
  assert.equal((await b.req(`${SERVER}/admin/all-sites`)).status, 403);
  assert.equal((await b.req(`${SERVER}/admin/api/all-sites/${ctx.sites.b}/status`)).status, 403);
  assert.equal((await b.form(`${SERVER}/admin/all-sites/${ctx.sites.a}/limit`, { csrf: csrfOf(portal), limit: '' })).status, 403);
});

test('calls are counted per site; unlimited unless the operator sets a limit', async () => {
  const calls = async () => Number((await (await owner.req(`${SERVER}/admin/all-sites`)).text()).split(wpB.base).at(-1).match(/heute (\d+)/)[1]);
  const setLimit = async (limit) => owner.form(`${SERVER}/admin/all-sites/${ctx.sites.b}/limit`, { csrf: await ownerCsrf(), limit });
  const before = await calls();
  await call(ctx.tokens.b, 'list_sites');
  await call(ctx.tokens.b, 'rest_request', { path: '/wp/v2/does-not-exist' });
  assert.equal(await calls(), before, 'listing and failed calls are free');
  await call(ctx.tokens.b, 'get_content', { id: 1 });
  assert.equal(await calls(), before + 1);
  await setLimit(String(before + 2));
  assert.equal((await call(ctx.tokens.b, 'get_content', { id: 1 })).isError, false);
  const blocked = await call(ctx.tokens.b, 'get_content', { id: 1 });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /Daily call limit reached/);
  assert.equal((await call(ctx.tokens.a, 'get_content', { id: 1 })).isError, false, 'other sites are not affected');
  await setLimit('abc');
  assert.equal((await call(ctx.tokens.b, 'get_content', { id: 1 })).isError, true, 'invalid input changes nothing');
  await setLimit('');
  assert.equal((await call(ctx.tokens.b, 'get_content', { id: 1 })).isError, false);
});

// ---------- security regressions (1.4.1) ----------

async function oauthClient(redirect) {
  const res = await fetch(`${SERVER}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }),
  });
  return (await res.json()).client_id;
}

const sha = (v) => crypto.createHash('sha256').update(v).digest('base64url');

test('an AI client gets access only after the user confirms it', async () => {
  const redirect = 'https://client.example/callback';
  const client_id = await oauthClient(redirect);
  const verifier = 'v'.repeat(50);
  const start = async (b) => {
    const r = await b.form(`${SERVER}/oauth/sso`, { client_id, redirect_uri: redirect, code_challenge: sha(verifier), state: 'xyz', site: wpA.base });
    return b.follow(r.headers.get('location'), 2);
  };
  // A foreign page can submit this form for a signed-in WordPress admin: nothing may be granted without a click.
  const b = browser();
  let res = await start(b);
  assert.equal(res.status, 200, `no automatic redirect, got ${res.headers.get('location')}`);
  let html = await res.text();
  assert.match(html, /client\.example/);
  assert.match(html, /Kunde Alpha/);
  let ticket = html.match(/name="ticket" value="([^"]+)"/)[1];
  // refused
  res = await b.form(`${SERVER}/oauth/consent`, { ticket, decision: 'deny' });
  let target = new URL(res.headers.get('location'));
  assert.equal(target.searchParams.get('error'), 'access_denied');
  assert.equal(target.searchParams.get('code'), null);
  assert.equal((await b.form(`${SERVER}/oauth/consent`, { ticket, decision: 'allow' })).status, 400, 'a ticket works once');
  // allowed
  ticket = (await (await start(b)).text()).match(/name="ticket" value="([^"]+)"/)[1];
  assert.equal((await browser().form(`${SERVER}/oauth/consent`, { ticket, decision: 'allow' })).status, 400, 'another browser cannot confirm');
  res = await b.form(`${SERVER}/oauth/consent`, { ticket, decision: 'allow' });
  target = new URL(res.headers.get('location'));
  assert.equal(target.searchParams.get('state'), 'xyz');
  const tok = await (await fetch(`${SERVER}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id, code: target.searchParams.get('code'), code_verifier: verifier, redirect_uri: redirect }),
  })).json();
  assert.equal(JSON.parse((await call(tok.access_token, 'list_sites')).text).sites[0].url, wpA.base);
});

test('a read request cannot be turned into a write', async () => {
  const before = wpA.state.requests.length;
  for (const [tool, args] of [
    ['rest_request', { path: '/wp/v2/posts/1', query: { _method: 'DELETE' } }],
    ['rest_request', { path: '/wp/v2/posts/1?_method=DELETE' }],
    ['rest_request', { path: '/wp/v2/posts/1?%5Fmethod=DELETE' }],
    ['rest_request', { path: '/wp/v2/posts/1?.method=DELETE' }], // PHP turns "." into "_"
    ['rest_request', { path: '/wp/v2/posts/1', query: { ' _method': 'DELETE' } }],
    ['rest_request', { path: '/wp/v2/posts?rest_route=/wp/v2/users' }],
    ['list_content', { extra_query: { _method: 'POST' } }],
    ['list_content', { namespace: 'wp/v2/posts/1?_method=DELETE&x=' }],
    ['get_content', { namespace: 'wp/v2/posts/1?_method=DELETE#', id: 1 }],
  ]) {
    const r = await call(ctx.tokens.a, tool, args);
    assert.ok(r.isError, `${tool} ${JSON.stringify(args)}: ${r.text.slice(0, 200)}`);
  }
  assert.deepEqual(wpA.state.requests.slice(before).filter((r) => !r.endsWith('/activity/log')), []);
});

test('protected routes cannot be reached through generic tools', async () => {
  const before = wpA.state.requests.length;
  for (const [tool, args] of [
    ['rest_request', { method: 'POST', path: '/cbmcp/v1/files/write', body: { path: 'themes/x/a.php', content: '' } }],
    ['rest_request', { path: '/cbmcp/v1/files/read?path=x' }],
    ['rest_request', { path: '/%63bmcp/v1/files/read' }],
    ['rest_request', { method: 'POST', path: '/batch/v1', body: { requests: [] } }],
    ['create_content', { namespace: 'cbmcp/v1/files', type: 'write', fields: { path: 'x', content: '' } }],
    ['create_content', { type: 'plugins', fields: { slug: 'x' } }],
    ['create_content', { type: 'users', fields: { roles: ['administrator'] } }],
    ['manage_term', { action: 'create', taxonomy: 'users', name: 'x' }],
  ]) {
    const r = await call(ctx.tokens.a, tool, args);
    assert.doesNotMatch(r.text, /APPROVAL REQUIRED/, 'nobody is asked to approve it');
    assert.ok(r.isError, `${tool} ${JSON.stringify(args)}: ${r.text.slice(0, 200)}`);
  }
  assert.deepEqual(wpA.state.requests.slice(before).filter((r) => !r.endsWith('/activity/log')), []);
});

test('the personal-data gate cannot be avoided by spelling the path differently', async () => {
  for (const [tool, args] of [
    ['rest_request', { path: '/wp/v2/%75sers' }],
    ['rest_request', { path: '/wp/v2/%2575sers' }],
    ['rest_request', { path: '//wp/v2/comments' }],
    ['rest_request', { path: '/wp/v2/posts?%5Fembed=1' }],
    ['list_content', { namespace: 'wp/v2/users', type: '1' }],
    ['list_terms', { taxonomy: 'comments' }],
  ]) assert.match((await call(ctx.tokens.a, tool, args)).text, /switched off/, `${tool} ${JSON.stringify(args)}`);
});

test('a site cannot register under the address of another site', async () => {
  const evil = await startMockWordPress({ port: PORT + 4, name: 'evil', user: 'eve', password: 'eeee ffff gggg', serverUrl: SERVER, home: wpA.base.replace('127.0.0.1', '127.0.0.1.nip.example') });
  try {
    const html = await (await browser().form(`${SERVER}/connect/start`, { site: evil.base, code: ctx.codes.b })).text();
    assert.ok(html.includes(`<strong>${evil.base}</strong>`), html);
    assert.doesNotMatch(html, /nip\.example/);
  } finally {
    evil.server.close();
  }
});

test('the return address must be a web address', async () => {
  const html = await (await browser().form(`${SERVER}/connect/start`, { site: wpA.base, code: ctx.codes.a, return: 'javascript://127.0.0.1/%0aalert(1)' })).text();
  assert.match(html, /Abbrechen/);
  assert.doesNotMatch(html, /href="javascript:/);
});

test('oversized answers are refused', async () => {
  const r = await call(ctx.tokens.b, 'rest_request', { path: '/wp/v2/big' });
  assert.ok(r.isError, r.text.slice(0, 100));
  assert.match(r.text, /too large/i);
});

test('the call limit cannot be avoided', async () => {
  const usageOf = async () => Number((await (await owner.req(`${SERVER}/admin/all-sites`)).text()).split(wpB.base).at(-1).match(/heute (\d+)/)[1]);
  const setLimit = async (limit) => owner.form(`${SERVER}/admin/all-sites/${ctx.sites.b}/limit`, { csrf: await ownerCsrf(), limit: String(limit) });
  const used = await usageOf();

  // parallel calls
  await setLimit(used + 2);
  const res = await Promise.all(Array.from({ length: 8 }, () => call(ctx.tokens.b, 'get_content', { id: 1 })));
  assert.equal(res.filter((r) => !r.isError).length, 2);
  assert.equal(await usageOf(), used + 2);

  // empty site id, all_sites
  assert.match((await call(ctx.tokens.b, 'get_content', { site: '', id: 1 })).text, /Daily call limit/);
  assert.match((await call(ctx.tokens.b, 'manage_updates', { site: 'x', all_sites: true })).text, /Daily call limit/);

  // no approval is asked for (or used up) when the limit is reached
  assert.match((await call(ctx.tokens.b, 'delete_content', { id: 1, force: true })).text, /Daily call limit/);
  await setLimit(used + 3);
  assert.match((await call(ctx.tokens.b, 'delete_content', { id: 1, force: true })).text, /APPROVAL REQUIRED/);
  assert.equal(await usageOf(), used + 2, 'a call waiting for approval is not counted');
  await setLimit(used + 2);

  // disconnect and connect again
  const { b, html } = await customerPortal(wpB);
  await b.form(`${SERVER}/admin/sites/${ctx.sites.b}/delete`, { csrf: csrfOf(html) });
  assert.equal((await connectWithCode(ctx.codes.b, wpB, 'bert', 'dddd eeee ffff')).status, 303);
  ctx.sites.b = JSON.parse((await call(ctx.tokens.b, 'list_sites')).text).sites[0].id;
  assert.match((await call(ctx.tokens.b, 'get_content', { id: 1 })).text, /Daily call limit/);
  await setLimit('');
  assert.equal((await call(ctx.tokens.b, 'get_content', { id: 1 })).isError, false);
});

test('a revoked application password is explained at sign-in', async () => {
  const [real] = wpB.server.listeners('request');
  wpB.server.removeAllListeners('request');
  wpB.server.on('request', (q, r) => {
    if (q.headers.authorization) q.headers.authorization = 'Basic revoked';
    real(q, r);
  });
  try {
    const html = await (await browser().follow(`${SERVER}/sso/start?site=${encodeURIComponent(wpB.base)}`)).text();
    assert.match(html, /nicht mehr gültig/);
  } finally {
    wpB.server.removeAllListeners('request');
    wpB.server.on('request', real);
  }
});

test('WordPress REST redirects to another host are blocked', async () => {
  const before = internalHits;
  const r = await call(ctx.tokens.a, 'rest_request', { path: '/wp/v2/redirect-test' });
  assert.ok(r.isError);
  assert.match(r.text, /Blocked redirect/);
  assert.doesNotMatch(r.text, /INTERNAL-SECRET/);
  assert.equal(internalHits, before);
});

test('front-end redirects to another host are blocked (fetch_page, audit_page)', async () => {
  const before = internalHits;
  for (const tool of ['fetch_page', 'audit_page']) {
    const r = await call(ctx.tokens.a, tool, { path: '/go/' });
    assert.ok(r.isError, tool);
    assert.doesNotMatch(r.text, /INTERNAL-SECRET/);
  }
  assert.equal(internalHits, before);
});

test('free REST writes need approval', async () => {
  const r = await call(ctx.tokens.a, 'rest_request', { method: 'DELETE', path: '/wp/v2/posts/1', query: { force: true } });
  assert.match(r.text, /APPROVAL REQUIRED/);
});

test('personal-data gate catches embeds and form tables', async () => {
  assert.match((await call(ctx.tokens.a, 'rest_request', { path: '/wp/v2/posts', query: { _embed: 1 } })).text, /switched off/);
  assert.match((await call(ctx.tokens.a, 'db_query', { sql: 'SELECT * FROM {prefix}fluentform_submissions LIMIT 5' })).text, /switched off/);
  assert.doesNotMatch((await call(ctx.tokens.a, 'db_query', { sql: 'SELECT ID, menu_order FROM {prefix}posts ORDER BY menu_order' })).text, /switched off/);
});

test('operator view of a customer area is read-only', async () => {
  await owner.form(`${SERVER}/admin/switch`, { csrf: await ownerCsrf(), ws: ctx.ws.b });
  const res = await owner.form(`${SERVER}/admin/privacy`, { csrf: await ownerCsrf(), retention: '30' });
  assert.match(decodeURIComponent(res.headers.get('location') ?? ''), /nur lesend/);
  const tok = await owner.form(`${SERVER}/admin/settings/token`, { csrf: await ownerCsrf(), label: 'owner-sneak' });
  assert.equal(tok.status, 303);
  await owner.form(`${SERVER}/admin/switch`, { csrf: await ownerCsrf(), ws: 'intern' });
  const { b } = await customerPortal(wpB);
  const priv = await (await b.req(`${SERVER}/admin/privacy`)).text();
  assert.match(priv, /value="90" selected/);
  const settings = await (await b.req(`${SERVER}/admin/settings`)).text();
  assert.doesNotMatch(settings, /owner-sneak/);
});

async function newCustomer(name) {
  const html = await (await owner.form(`${SERVER}/admin/customers`, { csrf: await ownerCsrf(), name })).text();
  return { code: html.match(/<code id="code">([^<]+)<\/code>/)[1], ws: html.match(/ID <code>([^<]+)<\/code>/)[1] };
}

async function customerSitePost(wp, data) {
  const { b, html } = await customerPortal(wp);
  const res = await b.form(`${SERVER}/admin/sites/manual`, { csrf: csrfOf(html), ...data });
  return decodeURIComponent(res.headers.get('location') ?? '');
}

test('a host that strips Authorization works with plugin 1.3.3 and is explained without it', async () => {
  const [plain, bridged] = await Promise.all([
    startMockWordPress({ port: PORT + 4, name: 'strip', user: 'sam', password: 'gggg hhhh', serverUrl: SERVER, stripAuth: true }),
    startMockWordPress({ port: PORT + 5, name: 'strip2', user: 'sam', password: 'gggg hhhh', serverUrl: SERVER, stripAuth: true, bridge133: true }),
  ]);
  try {
    const { ws, code } = await newCustomer('Kunde Strip');
    let to = new URL((await connectWithCode(code, plain, 'sam', 'gggg hhhh')).headers.get('location'));
    assert.match(to.searchParams.get('cbmcp_error') ?? '', /kommen bei WordPress nicht an.*1\.3\.3/s);
    to = new URL((await connectWithCode(code, bridged, 'sam', 'gggg hhhh')).headers.get('location'));
    assert.equal(to.searchParams.get('cbmcp_connected'), '1');
    assert.equal(bridged.state.link?.server, SERVER);
    await owner.form(`${SERVER}/admin/customers/${ws}/delete`, { csrf: await ownerCsrf(), confirm: 'Kunde Strip' });
  } finally {
    plain.server.close();
    bridged.server.close();
  }
});

test('a site can be connected with an application password typed in by the user', async () => {
  const extra = await startMockWordPress({ port: PORT + 6, name: 'manual', user: 'mia', password: 'iiii jjjj', serverUrl: SERVER });
  try {
    assert.match(await customerSitePost(wpA, { url: extra.base, user: 'mia', password: 'falsch' }), /schlägt fehl|nicht an/);
    assert.equal(extra.state.revoked, 0, 'the password of the user is never revoked after a failed attempt');
    const to = await customerSitePost(wpA, { url: extra.base, user: 'mia', password: 'iiii jjjj' });
    assert.match(to, /Verbunden/);
    const id = to.match(/\/admin\/sites\/([^?]+)/)[1];
    const sites = JSON.parse((await call(ctx.tokens.a, 'list_sites')).text).sites.map((x) => x.id);
    assert.ok(sites.includes(id));
    const { b, html } = await customerPortal(wpA);
    await b.form(`${SERVER}/admin/sites/${id}/delete`, { csrf: csrfOf(html) });
  } finally {
    extra.server.close();
  }
});

test('a typed-in password cannot take over a site of another customer', async () => {
  assert.match(await customerSitePost(wpA, { url: wpB.base, user: 'bert', password: 'dddd eeee ffff' }), /anderen Konto/);
});

test('wrong connection code is rejected', async () => {
  const res = await browser().form(`${SERVER}/connect/start`, { site: wpA.base, code: 'CBX-AAAA-BBBB-CCCC' });
  assert.equal(res.status, 401);
});

test('a site cannot be connected to a second customer', async () => {
  const res = await browser().form(`${SERVER}/connect/start`, { site: wpA.base, code: ctx.codes.b });
  assert.equal(res.status, 409);
});

test('each AI token only sees its own customer\'s site', async () => {
  const a = JSON.parse((await call(ctx.tokens.a, 'list_sites')).text);
  const b = JSON.parse((await call(ctx.tokens.b, 'list_sites')).text);
  assert.deepEqual(a.sites.map((s) => s.url), [wpA.base]);
  assert.deepEqual(b.sites.map((s) => s.url), [wpB.base]);
});

test('an AI token cannot address another customer\'s site by id', async () => {
  const r = await call(ctx.tokens.a, 'get_content', { site: ctx.sites.b, type: 'posts', id: 1 });
  assert.ok(r.isError);
  assert.match(r.text, /Unknown site/);
  assert.doesNotMatch(r.text, /beta/i);
});

test('personal data is pseudonymised and restored on write', async () => {
  const r = await call(ctx.tokens.a, 'list_content', { type: 'posts' });
  assert.doesNotMatch(r.text, /office@alpha\.at/);
  assert.doesNotMatch(r.text, /664 1234567/);
  const token = r.text.match(/\[\[pii:[a-f0-9]{10}\]\]/)[0];
  const w = await call(ctx.tokens.a, 'update_content', { type: 'posts', id: 1, content: `<p>Neu: ${token}</p>` });
  assert.ok(!w.isError, w.text);
  assert.equal(wpA.state.writes.at(-1).content, '<p>Neu: office@alpha.at</p>');
});

test('placeholders of one customer are useless for another', async () => {
  const r = await call(ctx.tokens.a, 'list_content', { type: 'posts' });
  const token = r.text.match(/\[\[pii:[a-f0-9]{10}\]\]/)[0];
  const w = await call(ctx.tokens.b, 'update_content', { type: 'posts', id: 1, content: token });
  assert.ok(w.isError);
  assert.match(w.text, /unknown or expired/);
  assert.equal(wpB.state.writes.length, 0);
});

test('personal-data endpoints are blocked by default', async () => {
  const r = await call(ctx.tokens.a, 'rest_request', { path: '/wp/v2/comments' });
  assert.match(r.text, /personal data .* switched off/);
});

test('approvals of one customer are invisible to another customer', async () => {
  const r = await call(ctx.tokens.a, 'delete_content', { type: 'posts', id: 1, force: true });
  const id = r.text.match(/approval_id="([a-f0-9]+)"/)[1];
  // customer B signs in with WordPress
  const b = browser();
  const res = await b.follow(`${SERVER}/sso/start?site=${encodeURIComponent(wpB.base)}&purpose=portal`);
  assert.equal(res.status, 200);
  const page = await (await b.req(`${SERVER}/admin/approvals/${id}`)).text();
  assert.doesNotMatch(page, /Freigeben<\/button>/);
  const list = await (await b.req(`${SERVER}/admin/approvals`)).text();
  assert.doesNotMatch(list, new RegExp(id));
});

test('customer portal via WordPress login shows only the own account', async () => {
  const a = browser();
  const res = await a.follow(`${SERVER}/sso/start?site=${encodeURIComponent(wpA.base)}&purpose=portal`);
  const html = await res.text();
  assert.match(html, /Kunde Alpha/);
  const sites = await (await a.req(`${SERVER}/admin/sites`)).text();
  assert.match(sites, new RegExp(wpA.base.replace(/[.:/]/g, '\\$&')));
  assert.doesNotMatch(sites, new RegExp(wpB.base.replace(/[.:/]/g, '\\$&')));
  assert.equal((await a.req(`${SERVER}/admin/customers`)).status, 403);
  const csrf = csrfOf(html);
  assert.equal((await a.form(`${SERVER}/admin/switch`, { csrf, ws: ctx.ws.b })).status, 403);
  const exp = await (await a.req(`${SERVER}/admin/privacy/export`)).text();
  assert.doesNotMatch(exp, /aaaa|bbbb|cccc/, 'export must not contain the application password');
  assert.doesNotMatch(exp, /beta/i);
});

test('SSO without the starting browser is rejected', async () => {
  const a = browser();
  const res = await a.req(`${SERVER}/sso/start?site=${encodeURIComponent(wpA.base)}&purpose=portal`);
  const wpUrl = res.headers.get('location');
  const back = await fetch(wpUrl, { redirect: 'manual' });
  const callback = back.headers.get('location');
  const other = browser();
  const r = await other.req(callback);
  assert.equal(r.status, 400);
});

test('operator limits remove tools for that customer only', async () => {
  await owner.form(`${SERVER}/admin/customers/${ctx.ws.a}/caps`, { csrf: await ownerCsrf(), block_file_write: '1', block_db_query: '1' });
  const toolsA = (await mcp(ctx.tokens.a, 'tools/list')).result.tools.map((t) => t.name);
  const toolsB = (await mcp(ctx.tokens.b, 'tools/list')).result.tools.map((t) => t.name);
  assert.ok(!toolsA.includes('file_write'));
  assert.ok(!toolsA.includes('db_query'));
  assert.ok(toolsB.includes('file_write'));
  assert.ok(!toolsA.includes('skill_save') && !toolsB.includes('skill_save'), 'AI must not be able to change skills');
});

test('activity summaries contain no personal data', async () => {
  const all = JSON.stringify(wpA.state.activity);
  assert.doesNotMatch(all, /office@alpha\.at/);
});

test('deleting a customer revokes access and WordPress credentials', async () => {
  const before = wpA.state.revoked;
  const res = await owner.form(`${SERVER}/admin/customers/${ctx.ws.a}/delete`, { csrf: await ownerCsrf(), confirm: 'Kunde Alpha' });
  assert.match(await res.text(), /Löschbestätigung/);
  assert.equal(wpA.state.revoked, before + 1);
  const r = await mcp(ctx.tokens.a, 'tools/list');
  assert.equal(r.status, 401);
  const b = JSON.parse((await call(ctx.tokens.b, 'list_sites')).text);
  assert.equal(b.sites.length, 1, 'other customers are unaffected');
});
