/**
 * Code & Blocks WordPress MCP – text helpers and route checks
 * Author: Code & Blocks by Marijan
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_PASSWORD ??= 'test-admin-password-123';
process.env.PUBLIC_URL ??= 'http://localhost:1';

const { htmlToText, pageTitle, removeElements, stripTags, webUrl } = await import('../dist/text.js');
const { assertNotBlocked, assertPlainRequest, contentRoute, plainRoute } = await import('../dist/routes.js');
const { WPClient } = await import('../dist/wp.js');

test('html becomes readable text', () => {
  const html = '<html><head><title> A &amp; B </title><style>x{}</style></head><body><header>Kopf</header><SCRIPT>var a="<p>";</SCRIPT><p>Eins</p><p>1 < 2</p></body></html>';
  assert.equal(pageTitle(html), 'A &amp; B');
  assert.equal(htmlToText(html).replace(/\s+/g, ' ').trim(), 'Kopf Eins 1 < 2');
  assert.equal(removeElements('a<script>b', ['script']).trim(), 'a');
  assert.equal(removeElements('İ<script>x</script>é', ['script']), 'İ é');
});

test('hostile pages are handled in linear time', () => {
  const n = 1_000_000;
  const started = Date.now();
  for (const unit of ['<', '<script', '<head ', '<title', '</div', '<a ', 'x']) {
    const html = unit.repeat(n / unit.length);
    htmlToText(html);
    pageTitle(html);
    stripTags(html);
  }
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
});

test('only web addresses become links', () => {
  assert.equal(webUrl('https://a.at/x'), 'https://a.at/x');
  for (const v of ['javascript:alert(1)', 'javascript://a.at/%0aalert(1)', 'data:text/html,x', '/x', '', undefined, 5]) assert.equal(webUrl(v), undefined);
});

test('normal routes keep working', () => {
  assert.equal(plainRoute('/wp/v2/templates/theme//header?x=1'), '/wp/v2/templates/theme/header');
  assertPlainRequest('/wc/v3/products?search=a%26b', { page: 2, 'filter[a]': 1 });
  assert.equal(contentRoute(undefined, 'posts', true), '/wp/v2/posts');
  assert.equal(contentRoute('acme/v1', 'book_items', true), '/acme/v1/book_items');
  assert.equal(contentRoute('wp/v2', 'users', false), '/wp/v2/users');
  const site = { id: 'x', url: 'https://a.at', user: 'u', appPassword: 'p' };
  assert.equal(new WPClient({ ...site, restBase: 'https://a.at/wp-json' }).buildUrl('/wp/v2/posts?a=1', { b: 2 }), 'https://a.at/wp-json/wp/v2/posts?a=1&b=2');
  assert.equal(new WPClient({ ...site, restBase: 'https://a.at/?rest_route=' }).buildUrl('/wp/v2/posts?a=1', { b: 2 }), 'https://a.at/?rest_route=/wp/v2/posts&a=1&b=2');
});

test('tools blocked by the operator stay blocked for rest_request', () => {
  const blocked = (t) => t === 'manage_plugin' || t === 'delete_content';
  assert.throws(() => assertNotBlocked('POST', '/wp/v2/plugins', blocked));
  assert.throws(() => assertNotBlocked('DELETE', '/wp/v2/pages/3', blocked));
  assertNotBlocked('GET', '/wp/v2/plugins', blocked);
  assertNotBlocked('POST', '/wp/v2/pages/3', blocked);
});

test('checking a page never blocks the server', async () => {
  const { analyseInThread } = await import('../dist/audit.js');
  const input = (html) => ({ html, pageUrl: 'https://a.at/', finalUrl: 'https://a.at/', status: 200, xRobots: '', ms: 1 });
  const ok = await analyseInThread(input('<html><head><title>Hallo</title></head><body><h1>Eins</h1><a href="#">leer</a></body></html>'));
  assert.equal(ok.seo.title, 'Hallo');
  assert.deepEqual(ok.headings.h1, ['Eins']);
  assert.equal(ok.links.dead.length, 1);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 50);
  await assert.rejects(analyseInThread(input('<div>'.repeat(200_000)), 1000), /too complex/);
  clearInterval(timer);
  assert.ok(ticks >= 10, `${ticks} ticks`);
});
