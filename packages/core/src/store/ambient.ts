// What the viewer sees reads quietly as they return to it. Hosts say only which surface is focused
// and when the viewer came back (the app foregrounded, the window focused, an idle tick); the
// policy (spacing, failure floor, joining a read in flight) is the surface's own store's.
import type * as V from '../wire';
import type { Catalogue } from './catalogue';
import type { Home } from './home';

/** A surface that reads quietly on return: Home, or a library's recommended rows (one tab's). */
export type AmbientSurface = { kind: 'home' } | { kind: 'library'; id: string; library: V.Library['kind']; tab?: string };

export class Ambient {
  private shown: AmbientSurface | undefined;

  constructor(private readonly home: Home, private readonly catalogue: Catalogue) {}

  /** The viewer focused this surface: it reads now if due. Returns what ends it (the surface lost focus). */
  show(surface: AmbientSurface): () => void {
    this.shown = surface;
    void this.returned();
    return () => { if (this.shown === surface) this.shown = undefined; };
  }

  /** The viewer came back: the surface on show, if any, reads if due (Home.refresh,
   * Catalogue.refreshLibraryRecommendations). A failure leaves what it shows. */
  returned(): Promise<void> {
    const surface = this.shown;
    if (surface?.kind === 'home') return this.home.refresh('ambient');
    if (surface) return this.catalogue.refreshLibraryRecommendations(surface.id, surface.library, surface.tab).then(() => {}, () => {});
    return Promise.resolve();
  }
}
