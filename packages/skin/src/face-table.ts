/** A typeface a native app has registered under its own name. */
export interface Face { name: string; weight: number | [number, number]; italic: boolean }

/**
 * The faces text can name, by family. A face is listed once it has loaded, never before: a style
 * naming a face still on its way reads the same after it lands, so native text drawn meanwhile with
 * a stand-in would keep the stand-in, measured for a font it does not draw with.
 */
export class FaceTable {
  private readonly faces = new Map<string, Face[]>();
  /** Loads under way, by face name, shared by everyone who asks for that face. */
  private readonly arriving = new Map<string, Promise<void>>();
  /** Moves as faces land: anything kept from what text could name belongs to one revision. */
  revision = 0;

  of(family: string): readonly Face[] {
    return this.faces.get(family.toLowerCase()) ?? [];
  }

  /** Settles when the face can be drawn with, or its load has failed. */
  add(family: string, face: Face, load: () => Promise<unknown>): Promise<void> {
    if (this.of(family).some(listed => listed.name === face.name)) return Promise.resolve();
    const under = this.arriving.get(face.name);
    if (under) return under;
    const key = family.toLowerCase();
    const arrival = load().then(
      () => { this.faces.set(key, [...this.of(family), face]); this.revision++; },
      () => undefined,
    ).finally(() => this.arriving.delete(face.name));
    this.arriving.set(face.name, arrival);
    return arrival;
  }
}
