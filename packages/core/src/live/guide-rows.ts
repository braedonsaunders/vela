import type { Channel } from '../wire';
import type { GuideChannel } from './guide';

type GuideRail = Pick<Channel, 'id' | 'name' | 'number' | 'group' | 'favorite' | 'failing'>;
interface DeferredRows {
  length: number;
  overrides: Map<number, GuideChannel>;
  read(index: number): GuideChannel;
  rail(index: number): GuideRail;
}
const deferredRows = new WeakMap<readonly GuideChannel[], DeferredRows>();

function rowPosition(key: PropertyKey, length: number): number {
  if (typeof key !== 'string') return -1;
  const index = Number(key);
  return index >= 0 && index < length && Number.isInteger(index) && String(index) === key ? index : -1;
}

function deferredGuideRows(data: DeferredRows): GuideChannel[] {
  const rows = new Proxy<GuideChannel[]>([], {
    get(target, key, receiver) {
      if (key === 'length') return data.length;
      const at = rowPosition(key, data.length);
      return at < 0 ? Reflect.get(target, key, receiver) : data.overrides.get(at) ?? data.read(at);
    },
    has(target, key) {
      return rowPosition(key, data.length) >= 0 || Reflect.has(target, key);
    },
    set(target, key, value, receiver) {
      const at = rowPosition(key, data.length);
      if (at < 0) return Reflect.set(target, key, value, receiver);
      data.overrides.set(at, value);
      return true;
    },
  });
  deferredRows.set(rows, data);
  return rows;
}

/** Budgeted guides materialize blank channels only when a reader needs a row. */
export function lazyGuideRows(channels: readonly Channel[], project: (channel: Channel) => GuideChannel): GuideChannel[] {
  const recent = new Map<number, GuideChannel>();
  return deferredGuideRows({
    length: channels.length,
    overrides: new Map(),
    rail: index => channels[index]!,
    read(index) {
      const cached = recent.get(index);
      if (cached) return cached;
      if (recent.size === 96) recent.delete(recent.keys().next().value!);
      const row = project(channels[index]!);
      recent.set(index, row);
      return row;
    },
  });
}

/** Copy only published overrides when the rows share an immutable lineup. */
export function copyGuideRows(rows: GuideChannel[], shareBase = false): GuideChannel[] {
  const data = deferredRows.get(rows);
  if (data) return deferredGuideRows({ ...data, overrides: new Map(data.overrides) });
  return shareBase ? deferredGuideRows({
    length: rows.length, overrides: new Map(), rail: index => rows[index]!, read: index => rows[index]!,
  }) : rows.slice();
}

/** The native rail reads the wire metadata without creating a guide row. */
export function guideRailAt(rows: readonly GuideChannel[], index: number): GuideRail | undefined {
  const data = deferredRows.get(rows);
  return data ? data.overrides.get(index) ?? data.rail(index) : rows[index];
}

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
  if (at !== undefined && guideRailAt(rows, at)?.id === id) return at;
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
    const cachedBase: GuideChannel[] = [], sourcePositions: number[] = [];
    const positions = new Map<number, number>(), index = new Map<string, number>();
    const lazy = deferredRows.get(basis.base);
    for (let i = 0; i < basis.base.length; i++) {
      const channel = basis.base[i]!;
      if (!keep(channel)) continue;
      const at = positions.size;
      positions.set(i, at);
      index.set(channel.id, at);
      if (lazy) sourcePositions.push(i);
      else cachedBase.push(channel);
    }
    const base = lazy ? deferredGuideRows({
      length: sourcePositions.length,
      overrides: new Map(),
      rail: index => lazy.rail(sourcePositions[index]!),
      read: index => lazy.read(sourcePositions[index]!),
    }) : cachedBase;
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
    if (latest === previous) latest = copyGuideRows(latest, true);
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

/** Keep an existing selection, or prefer the following row on an equal-distance tie.
 * Only a removed selection walks the old order, skipping whole runs of removed rows. */
export function restoredGuideRow(previous: readonly { id: string }[], row: number, count: number,
  indexOf: (id: string) => number | undefined, direction = 1): number {
  if (!count) return -1;
  const id = previous[row]?.id;
  const kept = id === undefined ? undefined : indexOf(id);
  if (kept !== undefined) return kept;
  if (id !== undefined) for (let distance = 1; distance < previous.length; distance++) {
    const next = previous[row + distance * direction];
    const other = previous[row - distance * direction];
    const index = next && indexOf(next.id);
    if (index !== undefined) return index;
    const fallback = other && indexOf(other.id);
    if (fallback !== undefined) return fallback;
  }
  return Math.max(0, Math.min(row, count - 1));
}

interface GuideGroupProjection {
  base: GuideChannel[];
  positions: ReadonlyMap<number, number>;
  index: ReadonlyMap<string, number>;
}
const groupsByBase = new WeakMap<GuideChannel[], Map<string, { order?: readonly string[]; groups: Map<string, GuideGroupProjection> }>>();

/** Index the groups of the current named guide together, once per lineup. */
export function guideGroupRows(rows: GuideChannel[], tab: string, order?: readonly string[]) {
  const base = bases.get(rows)?.base ?? rows;
  let tabs = groupsByBase.get(base);
  if (!tabs) groupsByBase.set(base, tabs = new Map());
  const cached = tabs.get(tab);
  if (cached && cached.order === order) return cached.groups;
  const groups = new Map<string, GuideGroupProjection>();
  const sourceIndex = bases.get(base)?.index ?? (order && new Map(base.map((row, i) => [row.id, i])));
  const positionsInOrder = order && sourceIndex ? order.flatMap(id => {
    const position = sourceIndex.get(id);
    return position === undefined ? [] : [position];
  }) : undefined;
  const members = new Map<string, number[]>();
  const add = (group: string, position: number) => {
    let bucket = members.get(group);
    if (!bucket) members.set(group, bucket = []);
    bucket.push(position);
  };
  for (let at = 0; at < (positionsInOrder?.length ?? base.length); at++) {
    const i = positionsInOrder?.[at] ?? at;
    if (tab && !base[i]!.guideIds.includes(tab)) continue;
    const channel = guideRailAt(base, i)!;
    if (tab || order) add('all', i);
    if (channel.group) add(`group:${channel.group}`, i);
    if (channel.favorite) add('favourites', i);
  }
  for (const [key, source] of members) {
    const positions = new Map<number, number>();
    const index = new Map<string, number>();
    source.forEach((position, i) => {
      positions.set(position, i);
      index.set(guideRailAt(base, position)!.id, i);
    });
    const projected = deferredGuideRows({
      length: source.length, overrides: new Map(),
      rail: i => guideRailAt(base, source[i]!)!, read: i => base[source[i]!]!,
    });
    setGuideRowsBasis(projected, { base: projected, changed: new Set(), index });
    groups.set(key, { base: projected, positions, index });
  }
  tabs.set(tab, { order, groups });
  return groups;
}
const emptyGroup: GuideChannel[] = [];

/** Install only the listed rows over the indexed group, including sparse native guide frames. */
export function projectedGuideGroup(rows: GuideChannel[], tab: string, filter: string,
  groups = guideGroupRows(rows, tab)): GuideChannel[] {
  if (!tab && filter === 'all' && !groups.has('all')) return rows;
  const group = groups.get(filter);
  if (!group) return emptyGroup;
  const basis = bases.get(rows);
  if (!basis?.changed.size) return group.base;
  const changed = new Set<number>();
  let result = group.base;
  const candidates = basis.changed.size <= group.positions.size ? basis.changed : group.positions.keys();
  for (const source of candidates) {
    if (!basis.changed.has(source)) continue;
    const position = group.positions.get(source);
    if (position === undefined) continue;
    if (!changed.size) result = copyGuideRows(group.base);
    changed.add(position);
    result[position] = rows[source]!;
  }
  if (changed.size) setGuideRowsBasis(result, { base: group.base, changed, index: group.index });
  return result;
}

const favouriteBases = new WeakMap<GuideChannel[], WeakMap<ReadonlyMap<string, boolean>, GuideGroupProjection>>();

/** Apply this viewer's device-local favourites above the source's channel flags. */
export function guideFavouriteRows(rows: GuideChannel[], choices: ReadonlyMap<string, boolean>): GuideChannel[] {
  if (!choices.size) return rows;
  const basis = bases.get(rows);
  const base = basis?.base ?? rows;
  let byChoice = favouriteBases.get(base);
  if (!byChoice) favouriteBases.set(base, byChoice = new WeakMap());
  let projection = byChoice.get(choices);
  const decorate = <T extends GuideRail>(row: T): T => {
    const favorite = choices.get(row.id);
    return favorite === undefined || favorite === row.favorite ? row : { ...row, favorite };
  };
  if (!projection) {
    const favourites: number[] = [], others: number[] = [];
    for (let i = 0; i < base.length; i++) {
      const row = guideRailAt(base, i)!;
      (choices.get(row.id) ?? row.favorite ? favourites : others).push(i);
    }
    const ordered = favourites.concat(others);
    const positions = new Map<number, number>();
    const index = new Map<string, number>();
    ordered.forEach((original, i) => {
      positions.set(original, i);
      index.set(guideRailAt(base, original)!.id, i);
    });
    const projected = deferredGuideRows({
      length: ordered.length, overrides: new Map(),
      rail: i => decorate(guideRailAt(base, ordered[i]!)!), read: i => decorate(base[ordered[i]!]!),
    });
    setGuideRowsBasis(projected, { base: projected, changed: new Set(), index });
    projection = { base: projected, positions, index };
    byChoice.set(choices, projection);
  }
  if (!basis?.changed.size) return projection.base;
  const result = copyGuideRows(projection.base);
  const changed = new Set<number>();
  for (const original of basis.changed) {
    const position = projection.positions.get(original)!;
    changed.add(position);
    result[position] = decorate(rows[original]!);
  }
  setGuideRowsBasis(result, { base: projection.base, changed, index: projection.index });
  return result;
}
