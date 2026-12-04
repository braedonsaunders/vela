// The renderer's version, on its own so tools (tools/screen-schema.ts) read it without the resolver.

/** The highest document renderer version this renderer draws (docs/skin-schema.md). Renderer 19
 * adds plugin screen documents and their blocks (docs/plugin-screens.md); renderer 20 adds built-in
 * page documents, skin experience overrides, platform and form variants, rich blocks and their parts,
 * generic block fallbacks and slot surfaces (docs/experiences.md); renderer 21 adds the bindings
 * env.canManageLibraries and nav.showLive and the press action manageLibraries; renderer 22 adds the
 * profile menu primitive (the `profileMenu` node and the document's `profileMenus` looks), the
 * binding env.canDownloads and the press actions downloads and addServer; renderer 23 adds the title ratings repeat and test. Renderer 24 adds
 * the Home library tiles collection and count. Renderer 25 adds full-colour multi-layer rating source
 * marks and the `$ui.rating*` sizing tokens. Renderer 26 adds disc menu and Versions title actions and bindings.
 * Renderer 27 adds the shared horizontal gutter on the root sections of standalone plugin pages.
 * Renderer 28 adds continuous paging for plugin source grids. */
export const RENDERER_VERSION = 28;
