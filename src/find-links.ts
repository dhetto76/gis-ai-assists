export type TextPart = { text: string; href?: string };

// A web address ends at a space, quote, bracket or backslash, so it can be found in JSON and scripts too.
const ADDRESS = String.raw`(?:https?:\/\/|\bwww\.)[\p{L}\p{N}][^\s<>"'“”‘’\x60{}|\\^\[\]]*`;
const NAMED = String.raw`\[([^\[\]\n]+)\]\((https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)\)`;

const count = (text: string, char: string) => text.split(char).length - 1;

/** The address without the sentence's own punctuation: "(see https://a.b/c)." links https://a.b/c. */
function trimEnd(address: string) {
  let url = address;
  for (;;) {
    if (/[.,;:!?*]$/.test(url) || (url.endsWith(')') && count(url, ')') > count(url, '('))) url = url.slice(0, -1);
    else return url;
  }
}

/** Only http and https addresses that parse are ever linked. */
function safeHref(address: string) {
  try {
    const url = new URL(/^www\./i.test(address) ? `https://${address}` : address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch { return undefined; }
}

/** Splits text into plain parts and links. `named` also reads [name](address), which in a script would be code. */
export function findLinks(text: string, named = true): TextPart[] {
  const parts: TextPart[] = []; let end = 0;
  const pattern = new RegExp(named ? `${NAMED}|${ADDRESS}` : ADDRESS, 'giu');
  for (const match of text.matchAll(pattern)) {
    const label = named ? match[1] : undefined;
    const shown = label ?? trimEnd(match[0]);
    const length = label ? match[0].length : shown.length;
    // An address that runs into {host} or [REDACTED] is incomplete: a link to half of it would go to the wrong place.
    if (!label && /[{[]/.test(text[match.index + match[0].length] ?? '')) continue;
    const href = safeHref(label ? match[2] : shown);
    if (!href) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push({ text: shown, href });
    end = match.index + length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}
