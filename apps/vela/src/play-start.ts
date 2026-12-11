import { VelaPlayer } from '@vela/player';

let actionNumber = 0;

export function markPlayStart(actionId: string, event: string): void {
  if (!/^play-[0-9]+-[0-9]+$/.test(actionId) || actionId.length > 48) return;
  VelaPlayer.markPlayStart?.(actionId, event);
}

export function beginPlayAction(): string {
  const id = `play-${Math.floor(performance.now())}-${++actionNumber}`;
  markPlayStart(id, 'press');
  return id;
}
