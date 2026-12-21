/**
 * Code & Blocks WordPress MCP – outbound request guard
 * Author: Code & Blocks by Marijan
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.ADMIN_PASSWORD ??= 'test-admin-password-123';
process.env.PUBLIC_URL ??= 'http://localhost:1';
delete process.env.ALLOW_PRIVATE_FETCH;

const { guardedFetch, isPrivateIp } = await import('../dist/net.js');
let srv;
let hits = 0;
let port;

before(async () => {
  srv = http.createServer((_q, r) => {
    hits++;
    r.end('internal');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  port = srv.address().port;
});
after(() => srv.close());

for (const url of [
  () => `http://127.0.0.1:${port}/`,
  () => `http://localhost:${port}/`,
  () => `http://localhost.:${port}/`, // resolved by DNS → blocked at connect time
  () => `http://[::1]:${port}/`,
  () => `http://0.0.0.0:${port}/`,
  () => `http://2130706433:${port}/`, // 127.0.0.1 as a number
  () => `http://[::ffff:127.0.0.1]:${port}/`, // becomes ::ffff:7f00:1
  () => `http://[::ffff:7f00:1]:${port}/`,
  () => 'http://[::ffff:10.0.0.1]/',
  () => 'http://[::127.0.0.1]/',
  () => 'http://[64:ff9b::a9fe:a9fe]/latest/meta-data/', // NAT64
  () => 'http://[2002:7f00:1::]/', // 6to4
  () => 'http://[fd00:ec2::254]/',
  () => 'http://169.254.169.254/latest/meta-data/',
  () => 'http://10.0.0.1/',
  () => 'http://192.168.1.1/',
  () => 'http://172.17.0.1:8000/',
  () => 'http://coolify.internal/',
  () => 'file:///etc/passwd',
  () => 'http://user:pass@example.com/',
]) {
  test(`blocked: ${url().replace(String(port), 'PORT')}`, async () => {
    const before = hits;
    // the guard itself must refuse, not a missing network
    await assert.rejects(guardedFetch(url(), { signal: AbortSignal.timeout(3000) }), (e) => /Refusing to connect|Unsupported protocol|credentials|ENOTFOUND localhost\./.test(`${e.message} ${e.cause?.message}`));
    assert.equal(hits, before);
  });
}

test('public addresses are not treated as private', () => {
  for (const ip of ['1.1.1.1', '2606:4700:4700::1111', '::ffff:1.1.1.1', '64:ff9b::101:101']) assert.equal(isPrivateIp(ip), false, ip);
  for (const ip of ['::', '::1', '::ffff:7f00:1', 'fe80::1%eth0', 'fc00::1', 'ff02::1', '0:0:0:0:0:ffff:c0a8:1']) assert.equal(isPrivateIp(ip), true, ip);
});
