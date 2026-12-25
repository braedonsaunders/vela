import { expect, type Screen } from 'e2e';

/** The underlying layout can be measured while the launch cover still blocks input. */
export async function waitForLaunchDismissal(screen: Screen) {
  await expect(screen.getByTestId('vela-launch')).toHaveCount(0, { timeout: 45_000 });
}
