/**
 * Code & Blocks WordPress MCP – page audit
 * Author: Code & Blocks by Marijan
 *
 * Reading a page can take the HTML parser very long when the page is built
 * that way (thousands of nested elements). The analysis therefore runs in a
 * separate thread that is stopped after a few seconds, so the server keeps
 * answering all other customers.
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { parse, type HTMLElement } from 'node-html-parser';

const TIME_LIMIT_MS = 10_000;
const MAX_PARALLEL = 3;
let running = 0;

const PLACEHOLDERS: [RegExp, string][] = [
  [/lorem ipsum|dolor sit amet|consectetur adipiscing/i, 'Lorem ipsum'],
  [/add your heading text here/i, 'Elementor default heading'],
  [/click edit button to change this text/i, 'Elementor default text'],
  [/your title goes here|your content goes here/i, 'Divi default text'],
  [/\b(your|add your|insert your) (text|heading|title|content|description) here\b/i, 'Placeholder text'],
  [/\b(ihr|dein|deine|ihre) (text|überschrift|titel|inhalt) (hier|steht hier)\b/i, 'Platzhaltertext'],
  [/\bbutton text\b|\bclick here\b|\bread more\b(?=\s*$)/i, 'Generic button text'],
  [/\bsample page\b|\bhello world!/i, 'WordPress sample content'],
  [/\b[\w.+-]{1,64}@example\.(com|org|net)\b|\bexample\.com\b/i, 'example.com address'],
  [/\b(555[-. ]\d{4}|123[-. ]456[-. ]7890|\+?1? ?\(?555\)?[-. ]\d{3}[-. ]\d{4})\b/, 'Dummy phone number'],
  [/\b(john|jane) doe\b|\bmax mustermann\b|\bmusterstra(ss|ß)e\b/i, 'Dummy name/address'],
];

export interface AuditInput {
  html: string;
  pageUrl: string;
  finalUrl: string;
  status: number;
  xRobots: string;
  ms: number;
}

export function analyse({ html, pageUrl, finalUrl, status, xRobots, ms }: AuditInput) {
  const url = new URL(pageUrl);
  const root = parse(html, { comment: false, blockTextElements: { script: false, style: false, noscript: false, pre: true } });
  const attr = (sel: string, a: string) => root.querySelector(sel)?.getAttribute(a)?.trim();
  const isHttps = url.protocol === 'https:';

  const og: Record<string, string> = {};
  for (const m of root.querySelectorAll('meta[property^="og:"], meta[name^="twitter:"]')) {
    const k = m.getAttribute('property') ?? m.getAttribute('name');
    if (k) og[k] = m.getAttribute('content') ?? '';
  }

  const headings = root.querySelectorAll('h1,h2,h3,h4,h5,h6').map((h) => ({
    level: Number(h.tagName.slice(1)),
    text: h.text.replace(/\s+/g, ' ').trim().slice(0, 120),
  }));
  const h1 = headings.filter((h) => h.level === 1);
  const skipped: string[] = [];
  for (let i = 1; i < headings.length; i++) {
    if (headings[i].level > headings[i - 1].level + 1) skipped.push(`h${headings[i - 1].level} → h${headings[i].level} ("${headings[i].text.slice(0, 40)}")`);
  }

  const imgs = root.querySelectorAll('img');
  const missingAlt = imgs
    .filter((i) => {
      const alt = i.getAttribute('alt');
      return alt === undefined || alt.trim() === '';
    })
    .map((i) => i.getAttribute('src') ?? i.getAttribute('data-src') ?? '')
    .filter((s) => s && !s.startsWith('data:'))
    .slice(0, 40);

  const host = url.hostname;
  const dead: { text: string; href: string | undefined }[] = [];
  let internal = 0;
  let external = 0;
  for (const a of root.querySelectorAll('a')) {
    const href = a.getAttribute('href')?.trim();
    const text = (a.text || a.getAttribute('aria-label') || a.querySelector('img')?.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!href || href === '#' || /^javascript:/i.test(href) || /example\.(com|org)/i.test(href)) {
      if (!a.getAttribute('data-toggle') && !a.getAttribute('aria-controls') && !a.getAttribute('role')) dead.push({ text, href });
      continue;
    }
    if (href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) continue;
    try {
      new URL(href, url).hostname === host ? internal++ : external++;
    } catch {
      dead.push({ text, href });
    }
  }

  const mixed = isHttps
    ? root
        .querySelectorAll('img[src^="http:"], script[src^="http:"], link[href^="http:"][rel="stylesheet"], iframe[src^="http:"]')
        .map((e) => e.getAttribute('src') ?? e.getAttribute('href'))
        .slice(0, 20)
    : [];

  const body = (root.querySelector('body') as HTMLElement | null) ?? root;
  const text = body.structuredText;
  const placeholders: { type: string; snippet: string }[] = [];
  for (const [re, type] of PLACEHOLDERS) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let m: RegExpExecArray | null;
    let n = 0;
    let lastEnd = -1000;
    while ((m = g.exec(text)) && n < 3) {
      if (m.index - lastEnd < 80) continue; // same passage already reported
      lastEnd = m.index + m[0].length;
      placeholders.push({ type, snippet: text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).replace(/\s+/g, ' ').trim() });
      n++;
    }
  }

  const robots = attr('meta[name="robots"]', 'content') ?? '';
  const bodyClass = body.getAttribute?.('class') ?? '';
  const builders = [
    [/elementor/, 'Elementor'],
    [/et_pb|et-db|divi/, 'Divi'],
    [/brxe-|bricks/, 'Bricks'],
    [/fl-builder/, 'Beaver Builder'],
    [/siteorigin-panels/, 'SiteOrigin'],
    [/breakdance/, 'Breakdance'],
    [/seedprod/, 'SeedProd'],
    [/pagelayer/, 'Pagelayer'],
    [/wp-block-|wp-site-blocks/, 'Blocks (Gutenberg)'],
  ]
    .filter(([re]) => (re as RegExp).test(html.slice(0, 400000)))
    .map(([, n]) => n);

  const issues: string[] = [];
  if (status >= 400) issues.push(`HTTP status ${status}`);
  if (!root.querySelector('title')?.text.trim()) issues.push('Missing <title>');
  if (!attr('meta[name="description"]', 'content')) issues.push('Missing meta description');
  if (h1.length === 0) issues.push('No H1');
  if (h1.length > 1) issues.push(`${h1.length} H1 headings`);
  if (skipped.length) issues.push(`${skipped.length} skipped heading level(s)`);
  if (missingAlt.length) issues.push(`${missingAlt.length} image(s) without alt text`);
  if (dead.length) issues.push(`${dead.length} dead/placeholder link(s)`);
  if (placeholders.length) issues.push(`${placeholders.length} placeholder text hit(s)`);
  if (mixed.length) issues.push(`${mixed.length} insecure http:// resource(s)`);
  if (/noindex/i.test(robots + xRobots)) issues.push('Page is set to noindex');
  if (!og['og:image']) issues.push('No og:image (social share preview)');

  return {
    url: finalUrl,
    status,
    response_ms: ms,
    html_kb: Math.round(html.length / 1024),
    issues,
    seo: {
      title: root.querySelector('title')?.text.trim(),
      description: attr('meta[name="description"]', 'content'),
      robots: robots || undefined,
      x_robots_tag: xRobots || undefined,
      canonical: attr('link[rel="canonical"]', 'href'),
      lang: root.querySelector('html')?.getAttribute('lang'),
      social: og,
    },
    headings: { h1: h1.map((h) => h.text), skipped_levels: skipped, outline: headings.slice(0, 60) },
    images: { total: imgs.length, missing_alt: missingAlt },
    links: { internal, external, dead: dead.slice(0, 40) },
    placeholders: placeholders.slice(0, 40),
    mixed_content: mixed,
    forms: root.querySelectorAll('form').length,
    builders,
    body_class: bodyClass.slice(0, 300) || undefined,
  };
}

export async function analyseInThread(input: AuditInput, timeLimitMs = TIME_LIMIT_MS): Promise<ReturnType<typeof analyse>> {
  if (running >= MAX_PARALLEL) throw new Error('Several pages are being checked right now. Try again in a few seconds.');
  running++;
  const worker = new Worker(new URL(import.meta.url), { workerData: { audit: input }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The page is too complex to check.')), timeLimitMs);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('The page could not be checked.')));
    });
  } finally {
    clearTimeout(timer);
    running--;
    await worker.terminate();
  }
}

if (!isMainThread && workerData?.audit) parentPort?.postMessage(analyse(workerData.audit as AuditInput));
