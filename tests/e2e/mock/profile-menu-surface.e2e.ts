import { describe, test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { runningBrowserPage } from '../muted-browser';
import { signInMockViewer } from './sign-in';

describe('Profile menu panel', () => {
  for (const canBlur of [true, false]) {
    test(`uses the skin's ${canBlur ? 'blurred tint' : 'opaque tint'} on phone and TV layouts`, async ({ app, browser, screen }) => {
      await signInMockViewer(app, screen);
      const page = runningBrowserPage(new URL(await browser.url()).origin);
      if (!canBlur) {
        await page.addInitScript(() => {
          const supports = CSS.supports.bind(CSS);
          CSS.supports = (property: string, value?: string) => property === 'backdrop-filter'
            ? false : value === undefined ? supports(property) : supports(property, value);
        });
        await page.reload();
      }

      for (const [layout, width, height] of [['phone', 402, 874], ['TV', 1920, 1080]] as const) {
        await browser.setViewport({ width, height });
        await screen.getByTestId('profile-menu').tap();
        const panel = page.getByTestId('profile-menu-panel');
        await panel.waitFor({ state: 'visible' });
        await expect(screen.getByTestId('profile-menu-panel')).toHaveAttribute('role', 'dialog');
        await expect.poll(() => panel.evaluate(element => getComputedStyle(element).opacity)).toBe('1');
        const skinPaint = await panel.evaluate(element => {
          const { backgroundColor, backdropFilter } = getComputedStyle(element);
          return { backgroundColor, backdropFilter };
        });
        if (canBlur) {
          expect(skinPaint.backgroundColor).toMatch(/^rgba\(17, 20, 25, 0\.96/);
          expect(skinPaint.backdropFilter).toMatch(/^blur\(/);
        } else {
          expect(skinPaint.backgroundColor).toBe('rgb(17, 20, 25)');
        }
        await app.screenshot(`profile-menu-${layout}-${canBlur ? 'blur' : 'solid'}`);
        await screen.getByTestId('profile-menu-dismiss').press('Escape');
        await expect(screen.getByTestId('profile-menu-panel')).toBeHidden();
      }
    });
  }
});
