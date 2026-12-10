import { tvControlScale } from '../../../tv-scale';

/** Profile columns follow the full viewport; the auth card has room for all four on desktop. */
export function profileGridColumns(width: number): 2 | 3 | 4 {
  return width < 520 ? 2 : width < 1000 ? 3 : 4;
}

export function profileInitials(name: string): string {
  return name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]!.toLocaleUpperCase()).join('') || '?';
}

export function nextProfilePin(pin: string, key: string): string {
  if (key === 'delete') return pin.slice(0, -1);
  return /^\d$/.test(key) && pin.length < 4 ? pin + key : pin;
}

export function profilePinInput(pin: string, key: string, busy: boolean) {
  const next = busy ? pin : nextProfilePin(pin, key);
  return { pin: next, submit: next !== pin && next.length === 4 };
}

/** Fit whole cards inside the TV stage's safe horizontal padding, up to six per row. */
export function tvProfileGrid(width: number, height = width * 9 / 16) {
  const available = Math.max(1, width - 64);
  const scale = tvControlScale(height);
  const gap = Math.max(1, Math.round(16 * scale));
  const avatarSize = Math.round(104 * scale);
  const cardWidth = Math.min(available, Math.max(1, Math.round(176 * scale)));
  const columns = Math.min(6, Math.floor((available + gap) / (cardWidth + gap)));
  return { columns, cardWidth, avatarSize: Math.min(avatarSize, Math.max(1, cardWidth - 16)), gap };
}

/** Each chosen line is rendered independently, so a long handle can shrink or ellipsize
 * without falling back to a character break. The estimate only chooses the word boundary. */
export function profileNameLines(name: string, width: number, fontSize: number): string[] {
  const words = name.trim().split(/\s+/u);
  const text = words.join(' ');
  if (words.length < 2 || !width || Array.from(text).length * fontSize * 0.55 <= width) return [text];
  let split = 1;
  let best = Infinity;
  for (let i = 1; i < words.length; i++) {
    const first = Array.from(words.slice(0, i).join(' ')).length;
    const second = Array.from(words.slice(i).join(' ')).length;
    const widest = Math.max(first, second);
    if (widest < best) { best = widest; split = i; }
  }
  return [words.slice(0, split).join(' '), words.slice(split).join(' ')];
}

/** Arrow targets for the web TV preview. Native TV uses the same rows for spatial focus. */
export function tvProfileNeighbor(index: number, columns: number, total: number, key: string): number | undefined {
  const row = Math.floor(index / columns);
  const count = (r: number) => Math.min(columns, total - r * columns);
  const vertical = (target: number) => {
    if (target < 0 || target * columns >= total) return undefined;
    const column = Math.floor(index % columns + (count(target) - count(row)) / 2);
    return target * columns + Math.max(0, Math.min(count(target) - 1, column));
  };
  switch (key) {
    case 'ArrowLeft': return index % columns > 0 ? index - 1 : undefined;
    case 'ArrowRight': return (index + 1) % columns > 0 && index + 1 < total ? index + 1 : undefined;
    case 'ArrowUp': return vertical(row - 1);
    case 'ArrowDown': return vertical(row + 1);
  }
}
