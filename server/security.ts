const secretPatterns = [
  /(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*[^,;\s}]+/gi,
  /(?:https?:\/\/)[^\s:@/]+:[^\s@/]+@/gi,
  /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/g,
];

export function scrubSecrets(value: unknown, denyFields: string[]): unknown {
  if (Array.isArray(value)) return value.map((v) => scrubSecrets(v, denyFields));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => !denyFields.some((d) => k.toLowerCase() === d.toLowerCase())).map(([k, v]) => [k, scrubSecrets(v, denyFields)]));
  if (typeof value === 'string') return secretPatterns.reduce((text, pattern) => text.replace(pattern, '[REDACTED]'), value);
  return value;
}
