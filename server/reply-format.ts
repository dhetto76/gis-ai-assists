/**
 * Reply format: headed sections (only those that apply), then a 4-line status block.
 * Older free-text and "Answer / Evidence" replies are mapped onto the same sections.
 */

export const SECTION_ORDER = ['conclusion', 'failedConnection', 'rootCause', 'evidence', 'expectedResult', 'recommendation', 'alternative', 'decisionRequired'] as const;
export const SECTION_HEADINGS: Record<(typeof SECTION_ORDER)[number], string> = {
  conclusion: 'CONCLUSION', failedConnection: 'FAILED CONNECTION', rootCause: 'ROOT CAUSE', evidence: 'EVIDENCE',
  expectedResult: 'EXPECTED RESULT', recommendation: 'RECOMMENDATION', alternative: 'ALTERNATIVE', decisionRequired: 'DECISION REQUIRED',
};
export const WORD_TARGET = { min: 100, max: 150, hardMax: 250 };

type Key = (typeof SECTION_ORDER)[number];
const headingAliases: Record<string, Key> = {
  CONCLUSION: 'conclusion', ANSWER: 'conclusion', SUMMARY: 'conclusion',
  'FAILED CONNECTION': 'failedConnection', 'ROOT CAUSE': 'rootCause', CAUSE: 'rootCause',
  EVIDENCE: 'evidence', 'EXPECTED RESULT': 'expectedResult', RECOMMENDATION: 'recommendation', 'NEXT STEP': 'recommendation',
  ALTERNATIVE: 'alternative', 'DECISION REQUIRED': 'decisionRequired', DECISION: 'decisionRequired',
};
const headingPattern = new RegExp(`^\\s*(?:#+\\s*)?\\**(${Object.keys(headingAliases).join('|')})\\**\\s*:?\\s*(.*)$`, 'i');
const tagPattern = /^\s*(?:[-*•]\s*)?\[(OK|ISSUE|VERIFY)\]\s*(.*)$/i;

export type EvidenceLine = { tag: 'OK' | 'ISSUE' | 'VERIFY'; text: string };
export type ParsedSections = { conclusion: string; failedConnection?: string; rootCause?: { classification: string; confidence: 'high' | 'medium' | 'low' }; evidence: EvidenceLine[]; expectedResult?: string; recommendation?: string; alternative?: string; decisionRequired?: string };

function parseEvidenceLine(line: string): EvidenceLine | undefined {
  const text = line.trim(); if (!text) return undefined;
  const tagged = tagPattern.exec(text);
  if (tagged) return { tag: tagged[1].toUpperCase() as EvidenceLine['tag'], text: tagged[2].trim() };
  return { tag: 'VERIFY', text: text.replace(/^[-*•]\s*/, '') };
}

function parseRootCause(text: string): ParsedSections['rootCause'] {
  const confidence = /\b(high|medium|low)\b(?:\s*confidence)?/i.exec(text)?.[1]?.toLowerCase() as 'high' | 'medium' | 'low' | undefined;
  const classification = text.replace(/[(\[]?\s*(?:confidence\s*[:=]?\s*)?\b(high|medium|low)\b(?:\s*confidence)?\s*[)\]]?/i, '').replace(/[\s,;·—-]+$/, '').trim();
  return { classification: classification || text.trim(), confidence: confidence || 'low' };
}

/** Parse headed text (new or legacy) into sections. Text with no headings becomes the CONCLUSION. */
export function parseReplyText(text: string): ParsedSections {
  const buckets = new Map<Key, string[]>(); let current: Key = 'conclusion';
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const heading = headingPattern.exec(raw);
    if (heading) { current = headingAliases[heading[1].toUpperCase()]; buckets.set(current, buckets.get(current) || []); if (heading[2].trim()) buckets.get(current)!.push(heading[2]); continue; }
    if (tagPattern.test(raw) && current !== 'evidence') { buckets.set('evidence', [...(buckets.get('evidence') || []), raw]); continue; }
    buckets.set(current, [...(buckets.get(current) || []), raw]);
  }
  const join = (key: Key) => buckets.get(key)?.join('\n').trim() || undefined;
  const sections: ParsedSections = { conclusion: join('conclusion') || text.trim(), evidence: (buckets.get('evidence') || []).map(parseEvidenceLine).filter((e): e is EvidenceLine => !!e) };
  for (const key of ['failedConnection', 'expectedResult', 'recommendation', 'alternative', 'decisionRequired'] as const) { const value = join(key); if (value) sections[key] = value; }
  const cause = join('rootCause'); if (cause) sections.rootCause = parseRootCause(cause);
  return sections;
}

/** zod preprocess: map legacy replies ({ conclusion: string }) onto the sectioned shape. */
export function normalizeReply(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input;
  const value = input as Record<string, unknown>;
  if (value.sections && typeof value.sections === 'object') return { format: 'sections', ...value };
  if (typeof value.conclusion === 'string') { const { conclusion, ...rest } = value; return { ...rest, format: 'legacy', sections: parseReplyText(conclusion) }; }
  return input;
}

export const wordCount = (text: string) => (text.match(/\S+/g) || []).length;

export function sectionsText(sections: ParsedSections): string {
  return [sections.conclusion, sections.failedConnection, sections.rootCause && `${sections.rootCause.classification} ${sections.rootCause.confidence}`,
    ...sections.evidence.map((e) => e.text), sections.expectedResult, sections.recommendation, sections.alternative, sections.decisionRequired].filter(Boolean).join(' ');
}

/** Rules for newly written AI replies. Returns problems; empty means the reply may be written. */
export function lintNewReply(sections: ParsedSections, context: { askerConfirmedFix?: boolean } = {}): { errors: string[]; warnings: string[] } {
  const errors: string[] = [], warnings: string[] = [];
  const words = wordCount(sectionsText(sections));
  if (words > WORD_TARGET.hardMax) errors.push(`Reply body is ${words} words; the maximum is ${WORD_TARGET.hardMax}.`);
  else if (words > WORD_TARGET.max || words < WORD_TARGET.min) warnings.push(`Reply body is ${words} words; aim for ${WORD_TARGET.min}–${WORD_TARGET.max}.`);
  if (!context.askerConfirmedFix && /\b(?:is|are|was|been|now|has been)\s+(?:fixed|resolved)\b|^\s*fixed\b/im.test(`${sections.conclusion}\n${sections.expectedResult || ''}`))
    errors.push('Do not say "fixed" until the asker\'s own run on their workspace shows it.');
  if (/\b(?:first I|then I|I tried|I initially|earlier I|after investigating)\b/i.test(sectionsText(sections))) warnings.push('Leave investigation history out of replies.');
  return { errors, warnings };
}
