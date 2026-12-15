/**
 * Finds earlier requests that ask the same thing as a question being typed, so the person can continue that thread
 * instead of starting a new one. It compares words only (no AI, nothing leaves the page): the same question in
 * different wording matches when most of its telling words are the same.
 */
import type { Request } from './types.js';

type Candidate = Pick<Request, 'uid' | 'id' | 'question' | 'createdAt' | 'scopeTag' | 'snapshot'> & { replies: Pick<Request['replies'][number], 'via' | 'message'>[] };
export type SimilarRequest<T> = { request: T; score: number; exact: boolean };

/** How much of the telling words must be shared (0 to 1). */
const THRESHOLD = 0.55;
/** A question with fewer telling words than this matches only when all of its words are the same. */
const MIN_WORDS = 3;

const STOP_WORDS = new Set(('a an and are as at be been but by can could did do does for from had has have hello help hey hi how i if in into is it its '
  + 'just kindly let me my need of on or our please should so some that the their them then there these they this those to try us want was we were what when where which who why will with would you your').split(' '));

/** "errors" → "error", "failed" / "failing" → "fail": enough for the same word in another form to match. */
const stem = (word: string) => {
  if (word.length < 5 || /\d/.test(word)) return word;
  const base = word.replace(/ies$/, 'y').replace(/(?:ing|ed)$/, '').replace(/([^s])s$/, '$1');
  return base.length < 3 ? word : base.replace(/([^aeiouls])\1$/, '$1').replace(/e$/, '');
};

/** The telling words of a text. A file path or web address counts as one word, so a shared path does not outweigh the question. */
export function tellingWords(text: string): Set<string> {
  const words: string[] = [];
  const rest = text.toLowerCase().replace(/"([a-z]:\\[^"\n]+|\\\\[^"\n]+)"|[a-z]:\\\S+|\\\\\S+|https?:\/\/\S+/g, (found) => { words.push(found.replace(/^"|["').,;:?!]+$/g, '')); return ' '; });
  for (const word of rest.match(/[\p{L}\p{M}\p{N}_]+/gu) || []) if (!STOP_WORDS.has(word)) words.push(stem(word));
  return new Set(words);
}

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const same = (a: unknown, b: unknown) => { const [x, y] = [a, b].map((v) => String(v || '').trim().toLowerCase()); return !x || !y || x === y; };

/**
 * The earlier requests that ask the same thing, best match first. The question and the person's follow-ups in each
 * thread are compared. A request for another scope or dataset is left out: that is a different question.
 */
export function findSimilar<T extends Candidate>(draft: { question: string; scopeTag?: string; dataset?: string }, requests: T[], limit = 3): SimilarRequest<T>[] {
  const typed = plain(draft.question); const words = tellingWords(draft.question); if (!typed || !words.size) return [];
  const threads = requests.map((request) => ({ request, texts: [request.question, ...request.replies.flatMap((r) => r.via === 'person' && r.message ? [r.message] : [])].map((text) => ({ text: plain(text), words: tellingWords(text) })) }));
  // A word found in many threads ("script", "app") says less than one found in few.
  const threadsWith = new Map<string, number>();
  for (const t of threads) for (const w of new Set(t.texts.flatMap((x) => [...x.words]))) threadsWith.set(w, (threadsWith.get(w) || 0) + 1);
  const weight = (w: string) => 1 + Math.log((threads.length + 1) / ((threadsWith.get(w) || 0) + 1));
  const total = (set: Iterable<string>) => [...set].reduce((sum, w) => sum + weight(w), 0);
  const score = (other: Set<string>) => {
    const shared = [...words].filter((w) => other.has(w));
    if (Math.min(words.size, other.size) < MIN_WORDS) return shared.length === words.size && words.size === other.size ? 1 : 0;
    return 2 * total(shared) / (total(words) + total(other));
  };
  return threads
    .filter(({ request: r }) => same(draft.scopeTag, r.scopeTag || r.snapshot.run?.scopeTag) && same(draft.dataset, r.snapshot.dataset))
    .map(({ request, texts }) => { const exact = texts.some((t) => t.text === typed); return { request, exact, score: exact ? 1 : Math.max(...texts.map((t) => score(t.words))) }; })
    .filter((m) => m.score >= THRESHOLD)
    .sort((a, b) => b.score - a.score || b.request.createdAt.localeCompare(a.request.createdAt)).slice(0, limit);
}
