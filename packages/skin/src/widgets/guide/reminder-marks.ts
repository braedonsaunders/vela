import { msg, type GuideProgramme } from '@vela/core';

export function canRemind(programme: Pick<GuideProgramme, 'id' | 'name' | 'airing' | 'ended' | 'span' | 'guideGap'>): boolean {
  if (programme.guideGap && !programme.id.startsWith('event:')) return false;
  return !!programme.id && !!programme.name.trim() && programme.span > 0 && !programme.airing && !programme.ended;
}

/** Escape a changing viewport into the same bounded buckets as the guide's own requests. */
export function reminderGuideWindow(origin: number | undefined, minutes: number, from: number, to: number) {
  if (origin === undefined || !Number.isFinite(origin)) return;
  const start = Math.max(0, Math.floor(from / 180) * 180);
  const end = Math.min(minutes, Math.ceil(to / 180) * 180);
  if (end <= start) return;
  return { from: new Date(origin + start * 60_000).toISOString(), until: new Date(origin + end * 60_000).toISOString() };
}

/** One inline glyph travels with the title on every guide drawing backend. */
export function reminderTitle(title: string, marked: boolean): string {
  return title && marked ? `🔔︎ ${title}` : title;
}

export function reminderAccessibility(marked: boolean): string {
  return marked ? `, ${msg('liveReminder.marked')}` : '';
}
