/**
 * Code & Blocks WordPress MCP – which REST routes the generic tools may call
 * Author: Code & Blocks by Marijan
 *
 * rest_request and the content tools take a route from the AI. Without these
 * checks a route could be written in a way that avoids the approvals, the
 * read-only mode, the operator's limits or the personal-data gate.
 */

export class RouteError extends Error {}

/** Decodes until nothing changes, so "%2575sers" and "%75sers" are both seen as "users". */
function decodeFully(v: string): string {
  let cur = v;
  for (let i = 0; i < 5; i++) {
    let next: string;
    try {
      next = decodeURIComponent(cur);
    } catch {
      throw new RouteError('Invalid path (broken % encoding)');
    }
    if (next === cur) return cur;
    cur = next;
  }
  throw new RouteError('Invalid path (encoded too often)');
}

/** The name PHP gives a query parameter: "%5Fembed[]", ".embed" and " _embed" all become "_embed". */
function phpName(key: string): string {
  return key
    .split('\0')[0]
    .replace(/^ +/, '')
    .replace(/(?!^)\[.*$/s, '')
    .replace(/[ .[]/g, '_')
    .toLowerCase();
}

/** Parameter names as WordPress will see them, from the path and the query. */
export function queryNames(path: string, query?: Record<string, unknown> | null, rawQuery?: string): string[] {
  const at = path.indexOf('?');
  const fromPath = at === -1 ? '' : path.slice(at + 1);
  const keys = [...new URLSearchParams(fromPath).keys(), ...new URLSearchParams(rawQuery ?? '').keys(), ...Object.keys(query ?? {})];
  return keys.map(phpName);
}

/** Route without query, decoded and with single slashes. Only for checks, not for sending. */
export function plainRoute(path: string): string {
  const route = decodeFully(path.split('?')[0]);
  if (/[\\#?&\u0000-\u001f]/.test(route) || route.split('/').includes('..')) throw new RouteError('Invalid path');
  return `/${route}`.replace(/\/{2,}/g, '/');
}

/**
 * Applies to every request to WordPress. "_method" would replace the HTTP
 * method (a GET becomes a DELETE), "rest_route" the whole route.
 */
export function assertPlainRequest(path: string, query?: Record<string, unknown> | null, rawQuery?: string) {
  plainRoute(path);
  if (path.includes('#')) throw new RouteError('Invalid path');
  const bad = queryNames(path, query, rawQuery).find((k) => k === '_method' || k === 'rest_route');
  if (bad) throw new RouteError(`The parameter "${bad}" is not allowed. Use the method and path arguments instead.`);
}

/** Has its own tools, with their own approvals and limits; batch can carry any other request. */
const RESERVED = /^\/(cbmcp|batch)(\/|$)|^\/wp-abilities\/.*\/run\/?$/i;

/** Writing here changes accounts, code or settings, not content. */
const SYSTEM = /^\/wp\/v2\/(users|plugins|themes|settings)(\/|$)/i;

export function assertGenericRoute(path: string) {
  if (RESERVED.test(plainRoute(path))) throw new RouteError('This route is not available here. Use the matching tool instead (file_*, db_query, manage_*, run_ability …).');
}

/** Route for the content and term tools. */
export function contentRoute(namespace: string | undefined, type: string, write: boolean): string {
  const space = (namespace ?? 'wp/v2').replace(/^\/+|\/+$/g, '');
  if (!/^[\w.-]+(\/[\w.-]+)*$/.test(space)) throw new RouteError(`Invalid namespace "${space}"`);
  if (!/^[\w.-]+$/.test(type)) throw new RouteError(`Invalid type "${type}"`);
  const route = `/${space}/${type}`;
  assertGenericRoute(route);
  if (write && SYSTEM.test(route)) throw new RouteError('Users, plugins, themes and settings cannot be changed with this tool. Use manage_plugin, activate_theme, site_settings or rest_request.');
  return route;
}

/** Tools the operator blocked must not come back through rest_request. */
const SAME_AS: { tool: string; route: RegExp; writeOnly?: boolean; method?: string }[] = [
  { tool: 'manage_plugin', route: /^\/wp\/v2\/plugins(\/|$)/i, writeOnly: true },
  { tool: 'site_settings', route: /^\/wp\/v2\/settings(\/|$)/i },
  { tool: 'upload_media', route: /^\/wp\/v2\/media\/?$/i, writeOnly: true },
  { tool: 'delete_content', route: /^\/wp\/v2\//i, method: 'DELETE' },
];

export function assertNotBlocked(method: string, path: string, isBlocked: (tool: string) => boolean) {
  const route = plainRoute(path);
  for (const s of SAME_AS) {
    if (s.writeOnly && method === 'GET') continue;
    if (s.method && s.method !== method) continue;
    if (s.route.test(route) && isBlocked(s.tool)) throw new RouteError('The operator switched this off for this account.');
  }
}
