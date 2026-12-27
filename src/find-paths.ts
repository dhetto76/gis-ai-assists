/** A piece of text; `path` is the file or folder it names, when it is clickable. */
export type PathPart = { text: string; path?: string };

// C:\ or C:/ or \\server, also with the doubled backslashes of JSON and scripts ("C:\\Apps"). Not the "s:/" of https://.
const START = /(?<![\p{L}\p{N}/\\])[A-Za-z]:(?:\\\\|\\|\/)(?![\\/])|(?<![\p{L}\p{N}:/\\])(?:\\\\\\\\|\\\\)(?=[\p{L}\p{N}])/gu;
const STOP = /[<>:"|?*\n\r\t'`“”‘{}[\]]/;
/** A word that ends the sentence's path: "C:\Apps\notes on GIS-02 and x.py" names C:\Apps\notes only. */
const WORDS = /^(?:a|an|the|on|in|to|and|or|is|are|was|were|has|had|have|from|with|at|by|for|of|as|not|then|into|contains?|holds?|exists?|lists?|using|via)$/i;
const EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,9}$/;
const SENTENCE_BREAK = /[,;]\s|\.\s|\.[A-Za-z][A-Za-z0-9]{0,9}[)\s]/;
const count = (text: string, char: string) => text.split(char).length - 1;

function trimEnd(value: string) {
  let v = value;
  while (/[.,;!\s]$/.test(v) || (v.endsWith(')') && count(v, ')') > count(v, '('))) v = v.slice(0, -1);
  return v;
}

/** The file or folder name at the start of `rest`. A name with spaces is taken only up to a file extension: "Default Version.sde". */
function lastName(rest: string) {
  const words = rest.split(' '); const first = trimEnd(words[0]);
  if (first !== words[0] || EXTENSION.test(first)) return first;
  for (let i = 1; i < Math.min(words.length, 6); i++) {
    const word = trimEnd(words[i]);
    if (WORDS.test(word)) break;
    if (EXTENSION.test(word)) return [...words.slice(0, i), word].join(' ');
    if (word !== words[i]) break;
  }
  return first;
}

function pathAt(text: string, start: number, prefix: string) {
  const unc = prefix.startsWith('\\');
  const separator = unc ? (prefix.length === 4 ? '\\\\' : '\\') : prefix.slice(2);
  const from = start + prefix.length; let end = from;
  while (end < text.length && !STOP.test(text[end])) end++;
  let run = text.slice(from, end);
  // The whole of a quoted text is the path, spaces included. In JSON the closing quote may itself be escaped.
  const open = text[start - 1] ?? ''; const close = open === '“' ? '”' : open;
  const quoted = !!open && /["'`“]/.test(open) && (text[end] === close) && !SENTENCE_BREAK.test(run);
  if (quoted && run.endsWith('\\') && !run.endsWith(separator)) run = run.slice(0, -1);
  // A name that runs into * or {name} is incomplete: only the folder before it is known.
  if (/[*{[<]/.test(text[end] ?? '') && !/\s$/.test(run)) run = run.slice(0, run.lastIndexOf(separator) + 1);

  const names: string[] = []; let length = 0; let folderEnds = 0; let rest = run;
  while (rest) {
    const at = rest.indexOf(separator); const name = at < 0 ? rest : rest.slice(0, at);
    // The other kind of slash (or a JSON escape such as \n) ends the path.
    const odd = name.search(/[\\/]/);
    if (at < 0 || odd >= 0 || !name || /^\s/.test(name) || (!quoted && SENTENCE_BREAK.test(name))) {
      const tail = odd >= 0 ? name.slice(0, odd) : name;
      const last = /^\s/.test(tail) ? '' : quoted && odd < 0 ? tail.trimEnd() : lastName(tail);
      if (last) { names.push(last); folderEnds = length; length += last.length; }
      break;
    }
    names.push(name); folderEnds = length; length += name.length + separator.length; rest = rest.slice(at + separator.length);
  }
  if (!unc && separator === '\\' && names.length === 1 && /^[nrt]$/.test(names[0])) return undefined; // "except E as b:\n": an escaped line break
  if (unc && names.length < 2) return undefined; // \\server alone is not a folder
  const root = unc ? '\\\\' : `${prefix[0]}:\\`;
  const shown = text.slice(start, from + length);
  const full = root + names.join('\\');
  // The folder and the file (or last folder) in it are two links.
  const split = names.length > (unc ? 2 : 0) && folderEnds > 0 || (!unc && names.length === 1);
  const cut = prefix.length + folderEnds;
  const parts: PathPart[] = split ? [{ text: shown.slice(0, cut), path: root + names.slice(0, -1).join('\\') }, { text: shown.slice(cut), path: full }] : [{ text: shown, path: full }];
  return { parts, end: from + length };
}

/** Splits text into plain parts and Windows paths. A path gives two parts: its folder, and the file or folder in it. */
export function findPaths(text: string): PathPart[] {
  const parts: PathPart[] = []; let end = 0;
  for (const match of text.matchAll(START)) {
    if (match.index < end) continue;
    const found = pathAt(text, match.index, match[0]); if (!found) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push(...found.parts); end = found.end;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}
