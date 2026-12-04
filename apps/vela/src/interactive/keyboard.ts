interface KeyHint {
  code: string;
  key: string;
  label: string;
}

/** Read display and input hints from an optional client-launch bridge event. */
export function readKeyboardHints(payload: unknown): KeyHint[] {
  if (!payload || typeof payload !== 'object' || !('keyboard' in payload) || !Array.isArray(payload.keyboard)) return [];
  const hints = new Map<string, KeyHint>();
  for (const item of payload.keyboard.slice(0, 32)) {
    if (!item || typeof item.code !== 'string' || !/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(item.code) ||
        item.code === 'Escape' || typeof item.key !== 'string' || typeof item.label !== 'string') continue;
    const key = item.key.trim().slice(0, 24);
    const label = item.label.trim().slice(0, 80);
    if (key && label && !hints.has(item.code)) hints.set(item.code, { code: item.code, key, label });
  }
  return [...hints.values()];
}
