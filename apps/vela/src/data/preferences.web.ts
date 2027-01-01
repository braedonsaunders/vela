// Plain preferences on the web: the page's storage, under their own prefix.
import type { SecretStore } from '@vela/core';

const PREFIX = 'vela.pref.';

export const preferences: SecretStore & { keys(): string[] } = {
  get: key => localStorage.getItem(PREFIX + key),
  set: (key, value) => localStorage.setItem(PREFIX + key, value),
  // The page's storage lists its keys (a native store cannot).
  keys: () => Object.keys(localStorage).filter(key => key.startsWith(PREFIX)).map(key => key.slice(PREFIX.length)),
};

export async function readPreference(key: string): Promise<string | null> { return preferences.get(key); }
