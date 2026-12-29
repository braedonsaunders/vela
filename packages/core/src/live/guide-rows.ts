import type { Channel } from '../wire';
import type { GuideChannel } from './guide';

/** Everything about a lineup that no listings answer can change, worked out once per lineup. */
export interface GuideLineup {
  /** Favourites first, then the server's own order: the guide's rows. */
  ordered: Channel[];
  index: Map<string, number>;
  groups: string[];
  guides: { id: string; name: string }[];
  tuneOrder: string[];
}

const lineups = new WeakMap<Channel[], GuideLineup>();

export function guideLineup(channels: Channel[]): GuideLineup {
  let lineup = lineups.get(channels);
  if (!lineup) {
    const ordered = [...channels.filter(channel => channel.favorite), ...channels.filter(channel => !channel.favorite)];
    const index = new Map<string, number>();
    const groups = new Set<string>(), guides = new Map<string, string>();
    ordered.forEach((channel, at) => {
      index.set(channel.id, at);
      if (channel.group) groups.add(channel.group);
    });
    for (const channel of channels) for (const guide of channel.guides ?? []) if (!guides.has(guide.id)) guides.set(guide.id, guide.name);
    lineup = { ordered, index, groups: [...groups], guides: [...guides].map(([id, name]) => ({ id, name })), tuneOrder: channels.map(channel => channel.id) };
    lineups.set(channels, lineup);
  }
  return lineup;
}

/** How a list of rows was made: `base` holds every channel without listings, and only the rows at
 * `changed` differ from it. Two lists over one base are compared, merged and searched by those rows,
 * so a listings answer for thirty channels costs the same in a lineup of a hundred and of 15,000. */
interface RowsBasis {
  base: GuideChannel[];
  changed: ReadonlySet<number>;
  index: ReadonlyMap<string, number>;
}
const bases = new WeakMap<readonly GuideChannel[], RowsBasis>();

export function setGuideRowsBasis(rows: readonly GuideChannel[], basis: RowsBasis): void {
  bases.set(rows, basis);
}

export function guideRowsBasis(rows: readonly GuideChannel[]): RowsBasis | undefined {
  return bases.get(rows);
}

/** Where a channel was last found in a list without an index of its own (a filtered guide). */
const places = new Map<string, number>();

/** The row holding this channel, or -1. Never walks an indexed lineup. */
export function guideRowIndex(rows: readonly GuideChannel[], id: string): number {
  if (!id) return -1;
  const at = bases.get(rows)?.index.get(id) ?? places.get(id);
  if (at !== undefined && rows[at]?.id === id) return at;
  if (bases.has(rows)) return -1;
  for (let index = 0; index < rows.length; index++) if (rows[index]!.id === id) {
    if (places.size > 512) places.clear();
    places.set(id, index);
    return index;
  }
  return -1;
}

export function guideRowById(rows: readonly GuideChannel[], id: string): GuideChannel | undefined {
  return rows[guideRowIndex(rows, id)];
}

/** The rows that can hold listings, in guide order; every row where the list has no basis. */
export function guideListedRows(rows: readonly GuideChannel[]): number[] | undefined {
  const basis = bases.get(rows);
  return basis && [...basis.changed].sort((a, b) => a - b);
}

/** The positions where two lists over one lineup can differ; undefined when they share none. */
export function guideRowsBetween(a: readonly GuideChannel[], b: readonly GuideChannel[]): Set<number> | undefined {
  const first = bases.get(a), second = bases.get(b);
  return first && second && first.base === second.base ? new Set([...first.changed, ...second.changed]) : undefined;
}

interface KeptRows {
  base: GuideChannel[];
  positions: Map<number, number>;
  index: Map<string, number>;
  latest: GuideChannel[];
  changed: ReadonlySet<number>;
}
const kept = new WeakMap<readonly GuideChannel[], Map<string, KeptRows>>();

/** The rows kept by a rule that reads only a channel's own facts (group, favourite, named Guide),
 * under `key`. Preserve the filtered lineup's index and sparse changes across listing answers. */
export function keepGuideRows(rows: GuideChannel[], key: string, keep: (row: GuideChannel) => boolean): GuideChannel[] {
  const basis = bases.get(rows);
  if (!basis) return rows.filter(keep);
  let choices = kept.get(basis.base);
  if (!choices) { choices = new Map(); kept.set(basis.base, choices); }
  let choice = choices.get(key);
  if (!choice) {
    const base: GuideChannel[] = [], positions = new Map<number, number>(), index = new Map<string, number>();
    for (let i = 0; i < basis.base.length; i++) {
      const channel = basis.base[i]!;
      if (!keep(channel)) continue;
      positions.set(i, base.length); index.set(channel.id, base.length); base.push(channel);
    }
    choice = { base, positions, index, latest: base, changed: new Set() };
    setGuideRowsBasis(base, { base, changed: choice.changed, index });
    if (choices.size > 16) choices.clear();
    choices.set(key, choice);
  }
  const changed = new Set<number>();
  const previous = choice.latest;
  let latest = previous;
  const update = (position: number, value: GuideChannel) => {
    if (latest[position] === value) return;
    if (latest === previous) latest = latest.slice();
    latest[position] = value;
  };
  for (const original of basis.changed) {
    const position = choice.positions.get(original);
    if (position === undefined) continue;
    changed.add(position);
    update(position, rows[original]!);
  }
  for (const position of choice.changed) {
    if (!changed.has(position)) update(position, choice.base[position]!);
  }
  if (latest !== previous) {
    setGuideRowsBasis(latest, { base: choice.base, changed, index: choice.index });
    choice.latest = latest;
    choice.changed = changed;
  }
  return latest;
}
