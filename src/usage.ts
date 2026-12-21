/**
 * Code & Blocks WordPress MCP – calls per site
 * Author: Code & Blocks by Marijan
 *
 * Counts successful tool calls per site and day. The operator can set a daily
 * limit per site; without one the site is unlimited (current free plan).
 * Only numbers are stored, never what a call did.
 */
import { all, get, run, tx } from './db.js';

export const USAGE_DAYS = 400;

const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
export const usageDay = (d = new Date()) => dayFormat.format(d);
const daysAgo = (n: number) => usageDay(new Date(Date.now() - n * 86_400_000));

export interface SiteUsage {
  today: number;
  month: number;
  limit: number | null;
}

export function siteUsage(wsId: string, siteId: string): SiteUsage {
  const site = get<{ call_limit: number | null }>('SELECT call_limit FROM sites WHERE id = :id AND workspace_id = :ws', { id: siteId, ws: wsId });
  const sum = get<{ today: number | null; month: number | null }>(
    'SELECT SUM(CASE WHEN day = :today THEN calls ELSE 0 END) AS today, SUM(calls) AS month FROM usage WHERE site_id = :id AND workspace_id = :ws AND day > :from',
    { today: usageDay(), id: siteId, ws: wsId, from: daysAgo(30) },
  );
  return { today: sum?.today ?? 0, month: sum?.month ?? 0, limit: site?.call_limit ?? null };
}

const limitMessage = (siteId: string, limit: number) =>
  `Daily call limit reached for site "${siteId}" (${limit} calls per day). Nothing was changed. The limit resets at midnight (Europe/Vienna). Tell the user; do not retry before then.`;

export type Reservation = { limited: string } | { limited?: undefined; giveBack: () => void };

/**
 * Counts one call per site before it runs. Checking and counting happen in one
 * step, so parallel calls cannot get past the limit. A call that fails or waits
 * for approval is given back.
 */
export function reserveCalls(wsId: string, siteIds: string[]): Reservation {
  const day = usageDay();
  return tx(() => {
    for (const id of siteIds) {
      const u = siteUsage(wsId, id);
      if (u.limit !== null && u.today >= u.limit) return { limited: limitMessage(id, u.limit) };
    }
    for (const id of siteIds) {
      run(
        `INSERT INTO usage (site_id, workspace_id, day, calls)
         SELECT id, workspace_id, :day, 1 FROM sites WHERE id = :id AND workspace_id = :ws
         ON CONFLICT(site_id, day) DO UPDATE SET calls = calls + 1`,
        { id, ws: wsId, day },
      );
    }
    return {
      giveBack: () => {
        for (const id of siteIds) run('UPDATE usage SET calls = calls - 1 WHERE site_id = :id AND workspace_id = :ws AND day = :day AND calls > 0', { id, ws: wsId, day });
      },
    };
  });
}

/** A disconnected site keeps its limit and today's calls, so connecting it again does not reset them. */
export function keepLimit(wsId: string, siteId: string, key: string) {
  const u = siteUsage(wsId, siteId);
  if (u.limit === null) return;
  run('INSERT OR REPLACE INTO kept_limits (workspace_id, site_key, call_limit, day, calls) VALUES (:ws, :key, :limit, :day, :calls)', { ws: wsId, key, limit: u.limit, day: usageDay(), calls: u.today });
}

export function restoreLimit(wsId: string, siteId: string, key: string) {
  const k = get<{ call_limit: number; day: string; calls: number }>('SELECT call_limit, day, calls FROM kept_limits WHERE workspace_id = :ws AND site_key = :key', { ws: wsId, key });
  if (!k) return;
  setCallLimit(siteId, k.call_limit);
  if (k.day === usageDay()) run('INSERT OR REPLACE INTO usage (site_id, workspace_id, day, calls) VALUES (:id, :ws, :day, :calls)', { id: siteId, ws: wsId, day: k.day, calls: k.calls });
  run('DELETE FROM kept_limits WHERE workspace_id = :ws AND site_key = :key', { ws: wsId, key });
}

/** null = unlimited */
export function setCallLimit(siteId: string, limit: number | null) {
  run('UPDATE sites SET call_limit = :limit WHERE id = :id', { id: siteId, limit });
}

export function allSites(): { id: string; workspaceId: string; name: string; url: string }[] {
  return all<any>('SELECT id, workspace_id, name, url FROM sites ORDER BY position, created_at').map((r) => ({ id: r.id, workspaceId: r.workspace_id, name: r.name, url: r.url }));
}

export function pruneUsage(): number {
  return Number(run('DELETE FROM usage WHERE day < :day', { day: daysAgo(USAGE_DAYS) }).changes);
}
