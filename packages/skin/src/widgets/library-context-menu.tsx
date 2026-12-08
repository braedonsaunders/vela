import { manageableLibraries, msg, orderLibraries, viewerLibraryOrder, type Destination } from '@vela/core';
import { useVela, useVelaState } from '@vela/core/react';
import { focusPressDoing, notePress, type Focusable } from '../escape';
import { useHost } from '../host';
import { AnchoredContextMenu, type CardMenuAnchor, type CardMenuOpenMode } from './card-context-menu';

export function LibraryContextMenu({ library, anchor, mode, opener, close }: {
  library: Pick<Destination, 'id' | 'kind' | 'name'>;
  anchor: CardMenuAnchor;
  mode: CardMenuOpenMode;
  opener: Focusable | null;
  close(): void;
}) {
  const { libraryOrders } = useVela();
  const host = useHost();
  const home = useVelaState(state => state.home);
  const libraries = useVelaState(state => state.libraries);
  const preference = useVelaState(viewerLibraryOrder);
  const rows = orderLibraries(manageableLibraries({ home, libraries }), preference);
  const visible = rows.filter(row => !row.hidden);
  const at = visible.findIndex(row => row.library.id === library.id);
  if (at < 0) return null;

  const actions = [
    ...(at > 0 ? [{ id: 'move-up', label: msg('libraries.moveUp'), icon: 'up', group: 'details' }] as const : []),
    ...(at < visible.length - 1 ? [{ id: 'move-down', label: msg('libraries.moveDown'), icon: 'down', group: 'details' }] as const : []),
    { id: 'hide', label: msg('libraries.hide'), icon: 'hide', group: 'details' } as const,
    ...(rows.some(row => row.hidden) ? [{ id: 'show-hidden', label: msg('libraries.showHidden'), icon: 'show', group: 'details' }] as const : []),
  ];
  return <AnchoredContextMenu title={library.name} anchor={anchor} mode={mode} opener={opener} close={close} actions={actions}
    run={(action, dismiss) => {
      switch (action.id) {
        case 'move-up':
          libraryOrders.moveUp(library.id, true);
          dismiss();
          break;
        case 'move-down':
          libraryOrders.moveDown(library.id, true);
          dismiss();
          break;
        case 'hide': {
          const nearby = (visible[at + 1] ?? visible[at - 1])?.library;
          dismiss(false);
          libraryOrders.setHidden(library.id, true);
          requestAnimationFrame(() => focusPressDoing([
            ...(nearby ? [`library:${nearby.id}`, ...(nearby.kind === 'live' ? ['live:'] : [])] : []),
            'manageLibraries:', 'home:',
          ]));
          break;
        }
        case 'show-hidden':
          dismiss(false, () => {
            notePress(opener, library.kind === 'live' ? 'live:' : `library:${library.id}`);
            host.dispatch('manageLibraries', '');
          });
          break;
      }
    }} />;
}
