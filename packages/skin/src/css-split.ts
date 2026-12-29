/** Split on whitespace and commas outside parentheses. */
export function splitTop(text: string, separator: 'space' | 'comma'): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    const splits = depth === 0 && (separator === 'comma' ? ch === ',' : /\s/.test(ch));
    if (splits) {
      if (current.trim()) out.push(current.trim());
      current = '';
    } else current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}
