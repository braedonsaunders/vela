import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

const NOTE = 'Movie night is Friday at 8';

test('Home draws the owner note above the hero artwork, and it scrolls away with the page', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1280, height: 800 });
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.route('**/vela/v0/appearance', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), announcement: NOTE } });
  });
  await app.open('/vela/?skin=cinematic-doc');
  await expect(screen.getByTestId('hero-primary').first()).toBeVisible();
  const note = page.getByText(NOTE, { exact: true }).filter({ visible: true }).first();
  await note.waitFor({ state: 'visible' });

  // The artwork layers let presses through, so ask what is painted on top with that turned off.
  const onTop = () => note.evaluate(element => {
    const style = document.createElement('style');
    style.textContent = '* { pointer-events: auto !important; }';
    document.head.append(style);
    try {
      const box = element.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + 4, box.top + box.height / 2);
      return top === element || element.contains(top);
    } finally {
      style.remove();
    }
  });
  await expect.poll(onTop).toBe(true);

  const scrolled = await note.evaluate(element => {
    let scroller = element.parentElement;
    while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (!scroller) return null;
    const before = element.getBoundingClientRect().top;
    scroller.scrollTop = 200;
    return Math.round(before - element.getBoundingClientRect().top);
  });
  expect(scrolled).toBe(200);
});

const skins = [
  'cinematic-doc', 'mochi', 'marquee', 'jellytwin', 'index', 'lounge',
  'latenight', 'kids', 'broadcast', 'ribbon', 'hubline', 'gallery', 'prism', 'starlit',
];

for (const viewport of [{ width: 1920, height: 1080 }, { width: 390, height: 844 }]) {
  test(`Home keeps the owner note below navigation in every skin at ${viewport.width}px`, async ({ app, browser, screen }) => {
    await signInMockViewer(app, screen);
    await browser.setViewport(viewport);
    const page = runningBrowserPage(new URL(await browser.url()).origin);
    await page.route('**/vela/v0/appearance', async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match': '' } });
      await route.fulfill({ response, json: { ...await response.json(), announcement: NOTE } });
    });
    await page.addInitScript(() => {
      const sample = () => {
        const capsule = document.querySelector<HTMLElement>('[data-testid="home-announcement"]');
        if (capsule && !document.querySelector('[data-testid="vela-launch"]') && !capsule.hasAttribute('data-first-top')) {
          const { top, height } = capsule.getBoundingClientRect();
          if (height > 0) capsule.setAttribute('data-first-top', String(top));
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });

    for (const skin of skins) {
      await page.evaluate(id => {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('vela.pref.skin.')) localStorage.removeItem(key);
        }
        localStorage.setItem('vela.pref.skin', id);
      }, skin);
      await app.open(`/vela/?skin=${skin}`);
      const note = page.getByText(NOTE, { exact: true }).filter({ visible: true }).first();
      await note.waitFor();
      await expect(screen.getByTestId('vela-launch')).toBeHidden();

      const covered = await note.evaluate(element => {
        const box = element.parentElement!.getBoundingClientRect();
        const navigation = Array.from(document.querySelectorAll('[role="navigation"], nav'))
          .map(node => node.getBoundingClientRect())
          .filter(rect => rect.width > 0 && rect.height > 0);
        // A header runs across the note's column near the top. Rails and bottom
        // docks must also stay clear of the capsule.
        return navigation.length === 0 || navigation.some(rect => {
          const sameColumn = rect.left < box.right && rect.right > box.left;
          const header = rect.top < innerHeight / 2 && rect.width > innerWidth / 2;
          return sameColumn && (header ? box.top < rect.bottom : box.top < rect.bottom && box.bottom > rect.top);
        });
      });
      expect({ skin, covered }).toEqual({ skin, covered: false });
      const capsule = page.getByTestId('home-announcement');
      await capsule.waitFor();
      await expect.poll(() => capsule.evaluate(node => {
        const first = node.getAttribute('data-first-top');
        return first !== null && Math.abs(node.getBoundingClientRect().top - Number(first)) <= 1;
      })).toBe(true);
    }
  });
}

test('a long TV owner note leaves the hero controls visible when Resume takes focus', async ({ app, browser, screen }) => {
  await browser.setViewport({ width: 1920, height: 1080 });
  await signInMockViewer(app, screen);
  const page = runningBrowserPage(new URL(await browser.url()).origin);
  await page.addInitScript(() => {
    // Read the TV layout facts on startup while retaining the same-origin mock sign-in.
    Object.defineProperty(window, '__VELA_WEB_APP_HOST__', {
      configurable: true,
      get() {
        Reflect.deleteProperty(window, '__VELA_WEB_APP_HOST__');
        return { tv: { tvFocus: 'none', tvFormFactor: true, tvKeyboard: false, staticDocumentMotion: true } };
      },
    });
    localStorage.setItem('vela.pref.tv-interface-size', 'large');
  });

  let announcement = NOTE;
  await page.route('**/vela/v0/appearance', async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), 'if-none-match': '' } });
    await route.fulfill({ response, json: { ...await response.json(), announcement } });
  });
  const open = async () => {
    await app.open('/vela/?skin=cinematic-doc');
    await page.getByText(announcement, { exact: true }).waitFor();
    await expect(screen.getByTestId('vela-launch')).toBeHidden();
    const primary = page.getByTestId('hero-primary').first();
    await primary.waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const note = page.getByTestId('home-announcement');
    const original = await note.boundingBox();
    expect(original?.y).toBeGreaterThan(0);
    const controls = await page.getByTestId(/^(hero-primary|hero-more|hero-segment-0|hero-next)$/).all();
    expect(controls.length).toBe(4);
    for (const control of controls) {
      const action = await control.boundingBox();
      expect(action?.y).toBeGreaterThanOrEqual((original?.y ?? 0) + (original?.height ?? 0));
      expect((action?.y ?? 1080) + (action?.height ?? 1)).toBeLessThanOrEqual(1080);
    }
    await primary.evaluate(node => (node as HTMLElement).focus());
    expect(await note.boundingBox()).toEqual(original);
    await app.screenshot(announcement === NOTE ? 'short-tv-note' : 'long-tv-note');
    return original?.height ?? 0;
  };

  const short = await open();
  announcement = NOTE + '. The screening starts in the living room. If you are joining from another room, start a few minutes early so everyone can watch together. The documentary and two bonus features will stay available through Sunday night. The final screening starts at 9 on Sunday.';
  const long = await open();
  expect(long).toBeGreaterThan(short);
});
