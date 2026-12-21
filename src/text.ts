/**
 * Code & Blocks WordPress MCP – HTML to text
 * Author: Code & Blocks by Marijan
 *
 * Pages and error messages come from other servers. Regular expressions like
 * /<script[\s\S]*?<\/script>/ or /<[^>]+>/ need quadratic time for input such
 * as "<<<<…" and would stop the server for every customer. These helpers read
 * the text once from start to end.
 */

const isNameEnd = (c: string | undefined) => c === undefined || /[\s/>]/.test(c);

/** Finds "<name" or "</name" (as a whole tag name) in lower-case html. */
function findTag(lower: string, tag: string, from: number): number {
  for (let i = lower.indexOf(tag, from); i !== -1; i = lower.indexOf(tag, i + tag.length)) {
    if (isNameEnd(lower[i + tag.length])) return i;
  }
  return -1;
}

/** Lower-cases ASCII only, so positions stay the same as in the original text. */
const asciiLower = (s: string) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());

/** Removes the elements including their content. An element without an end tag reaches to the end, like in a browser. */
export function removeElements(html: string, names: string[]): string {
  let out = html;
  for (const name of names) {
    const lower = asciiLower(out);
    const parts: string[] = [];
    let pos = 0;
    for (;;) {
      const start = findTag(lower, `<${name}`, pos);
      if (start === -1) break;
      parts.push(out.slice(pos, start), ' ');
      const end = findTag(lower, `</${name}`, start);
      const close = end === -1 ? -1 : lower.indexOf('>', end);
      pos = close === -1 ? out.length : close + 1;
    }
    if (pos > 0) out = parts.join('') + out.slice(pos);
  }
  return out;
}

/** Replaces every tag. A "<" that starts no tag stays. */
export function stripTags(html: string, replacement = ' '): string {
  return html.replace(/<[^<>]+>/g, replacement);
}

/** Visible text of a page, block elements on their own lines. */
export function htmlToText(html: string): string {
  const visible = removeElements(html, ['head', 'script', 'style', 'noscript', 'svg', 'template']);
  return stripTags(visible.replace(/<\/(p|div|h[1-6]|li|tr|section|article|header|footer|br)>/gi, '\n'));
}

export function pageTitle(html: string): string | undefined {
  const lower = asciiLower(html);
  const start = findTag(lower, '<title', 0);
  const open = start === -1 ? -1 : lower.indexOf('>', start);
  const end = open === -1 ? -1 : lower.indexOf('</title', open);
  return end === -1 ? undefined : html.slice(open + 1, end).trim();
}

/** Only web addresses may become links (never javascript: and the like). */
export function webUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? v : undefined;
  } catch {
    return undefined;
  }
}
