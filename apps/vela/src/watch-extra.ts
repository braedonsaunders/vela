import { msg, type Extra } from '@vela/core';

type TitleExtras = Record<string, { value?: { title: readonly { name: string }[]; extras: readonly Extra[] } } | undefined>;

export function watchExtra(titles: TitleExtras, id: string) {
  for (const entry of Object.values(titles)) {
    const detail = entry?.value;
    const extra = detail?.extras.find(item => item.id === id);
    if (extra) return { extra, title: detail?.title[0]?.name };
  }
  return undefined;
}

export function extraWatchTitle(extra: Pick<Extra, 'kind' | 'name'>, title?: string): string {
  const kind = extra.kind === 'trailer' ? msg('player.extra.trailer')
    : extra.kind === 'featurette' ? msg('player.extra.featurette') : msg('player.extra.generic');
  const label = extra.kind === 'trailer' ? kind : extra.name.trim() || kind;
  const parent = title?.trim();
  if (!parent || label === parent || label.startsWith(`${parent} · `)) return label;
  return `${parent} · ${label}`;
}
