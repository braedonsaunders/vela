import type { LineupEvent } from '../wire';

export type ListingChange = { from: number; until: number };
export interface GuideUpdate {
  channels?: string;
  listings?: ListingChange[] | null;
}

function merge(earlier: GuideUpdate, later: GuideUpdate): GuideUpdate {
  const a = earlier.listings, b = later.listings;
  const ranges = a && b ? [...a, ...b] : b === undefined ? a : a === undefined ? b : null;
  return { channels: later.channels ?? earlier.channels, listings: ranges && ranges.length > 8 ? null : ranges };
}

/** Revisions are acknowledged only after the corresponding visible read completes.
 * The latest queued or running revision also suppresses duplicate snapshots. */
export class GuideUpdates {
  private saved?: string;
  private seen = false;
  private queued?: GuideUpdate;
  private running?: GuideUpdate;

  get supported(): boolean { return this.seen; }
  get pending(): boolean { return this.queued !== undefined; }

  receive(event: LineupEvent, snapshot: boolean, cached: { channels: boolean; listings: boolean }): boolean {
    const channels = event.channelsRevision;
    const first = !this.seen;
    this.seen = true;
    if (first && !cached.channels) this.saved = channels;
    const channelChange = channels !== (this.queued?.channels ?? this.running?.channels ?? this.saved);
    const listingChange = snapshot ? cached.listings ? null : undefined : event.listings === 'all' ? null
      : event.listings ? [{ from: Date.parse(event.listings.from), until: Date.parse(event.listings.until) }] : undefined;
    if (!channelChange && listingChange === undefined) return false;
    this.queued = merge(this.queued ?? {}, { channels: channelChange ? channels : undefined, listings: listingChange });
    return true;
  }

  reconcileOpening(snapshot: string, read: string | undefined): boolean {
    if (read === undefined || read === snapshot || this.saved !== snapshot || this.running?.channels !== undefined ||
        this.queued?.channels !== undefined) return false;
    this.saved = read;
    return this.receive({ type: 'lineup', channelsRevision: snapshot }, true, { channels: true, listings: false });
  }

  take(): GuideUpdate | undefined {
    if (this.running || !this.queued) return;
    this.running = this.queued;
    this.queued = undefined;
    return this.running;
  }

  finish(update: GuideUpdate, success: boolean, channelsRead = success): void {
    if (this.running !== update) return;
    this.running = undefined;
    if (channelsRead && update.channels !== undefined) this.saved = update.channels;
    const failed = { channels: channelsRead ? undefined : update.channels, listings: success ? undefined : update.listings };
    if (failed.channels !== undefined || failed.listings !== undefined) this.queued = merge(failed, this.queued ?? {});
  }
}
