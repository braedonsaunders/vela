import { expect, type Screen } from 'e2e';

export const openSettings = async (screen: Screen) => {
  await screen.getByTestId('profile-menu').tap();
  await screen.getByTestId('profile-settings').tap();
  await expect(screen.getByRole('heading', 'Settings')).toBeVisible({ timeout: 45_000 });
};

export const leaveSettings = async (screen: Screen) => {
  await screen.getByTestId('settings-back').tap();
  await expect(screen.getByTestId('settings-screen')).toBeHidden();
};

export const choiceIn = (screen: Screen, group: string, label: string) =>
  screen.getByRole('radiogroup', group).getByRole('radio', label);

export const openPlayerPreferences = async (screen: Screen) => {
  await screen.getByTestId('player-more-button').tap();
  await screen.getByTestId('player-preferences-button').tap();
  await expect(screen.getByTestId('player-menu')).toHaveAttribute('aria-label', 'Player preferences');
};
