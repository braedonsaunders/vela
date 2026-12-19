/**
 * Which retained section scene may take TV focus, and which one Down from the
 * shell navigation enters. Hosts supply only facts (`focused`, the active and
 * outgoing scene keys); this module holds no platform or focus-mode branch, so
 * guided and system TV hosts share the same rule.
 *
 * Each retained scene owns its own focus guide, so a guide only ever recalls
 * focus targets inside its own scene. A shared guide over every retained scene
 * could recall an element in a hidden scene: the native guide reports success
 * for an attached-but-hidden remembered element, and Down then does nothing.
 */
export interface SectionGuideFacts {
  /** The sections page itself is focused (not covered by another route). */
  focused: boolean;
  /** Key of the currently selected section scene. */
  activeKey: string;
  /** Key of the scene still sliding out, if any. It stays visible briefly but must not take focus. */
  outgoingKey?: string | null;
}

/** True only for the active scene while the page is focused. Inactive and outgoing scenes never accept focus. */
export function sectionGuideAcceptsFocus(sceneKey: string, facts: SectionGuideFacts): boolean {
  return facts.focused && sceneKey === facts.activeKey && sceneKey !== facts.outgoingKey;
}

/** The one scene key whose guide is the SectionBodyFocus destination, or undefined when none may be entered. */
export function sectionBodyGuideKey(sceneKeys: Iterable<string>, facts: SectionGuideFacts): string | undefined {
  if (!sectionGuideAcceptsFocus(facts.activeKey, facts)) return undefined;
  for (const key of sceneKeys) {
    if (key === facts.activeKey) return key;
  }
  return undefined;
}

/** The registered guide for the active scene only; an inactive or outgoing guide is never returned. */
export function sectionBodyGuide<T>(guides: ReadonlyMap<string, T>, facts: SectionGuideFacts): T | undefined {
  const key = sectionBodyGuideKey(guides.keys(), facts);
  return key === undefined ? undefined : guides.get(key);
}
