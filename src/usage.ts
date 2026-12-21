/**
 * Code & Blocks WordPress MCP – calls per site
 * Author: Code & Blocks by Marijan
 *
 * Counts successful tool calls per site and day. The operator can set a daily
 * limit per site; without one the site is unlimited (current free plan).
 * Only numbers are stored, never what a call did.
 */
import { all, get, run } from './db.js';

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

export function limitReached(wsId: string, siteId: string): string | undefined {
  const u = siteUsage(wsId, siteId);
  if (u.limit === null || u.today < u.limit) return undefined;
  return `Daily call limit reached for site "${siteId}" (${u.limit} calls per day). Nothing was changed. The limit resets at midnight (Europe/Vienna). Tell the user; do not retry before then.`;
}

export function countCall(wsId: string, siteId: string) {
  run(
    `INSERT INTO usage (site_id, workspace_id, day, calls)
     SELECT id, workspace_id, :day, 1 FROM sites WHERE id = :id AND workspace_id = :ws
     ON CONFLICT(site_id, day) DO UPDATE SET calls = calls + 1`,
    { id: siteId, ws: wsId, day: usageDay() },
  );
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
