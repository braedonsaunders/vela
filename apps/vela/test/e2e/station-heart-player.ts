// A minimal browser fixture for the station heart inside a card link. The real helper cancels
// the link default and propagation; the page proves the address does not change on a tap.
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { cancelLinkPress } from '../../../../packages/skin/src/link-press';

declare global { interface Window { stationHeart: { open(): void; favorited(): boolean } } }
let favorited = false;

function App() {
  return createElement('a', { href: '/watch/station-1', id: 'card' },
    createElement('button', {
      id: 'heart', type: 'button',
      onClick: (event: { preventDefault(): void; stopPropagation(): void }) => {
        cancelLinkPress(event);
        favorited = true;
      },
    }, 'heart'));
}

export const fixture = {
  open() {
    createRoot(document.querySelector('main')!).render(createElement(App));
  },
  favorited: () => favorited,
};

Object.assign(window, { stationHeart: fixture });
