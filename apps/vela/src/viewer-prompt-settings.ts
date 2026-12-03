export interface ViewerPromptSettings {
  onOpen: boolean;
  awayHours: number;
}

export const VIEWER_AWAY_HOURS = [0, 1, 2, 4, 8, 24] as const;

export function viewerPromptSettings(raw: string | null): ViewerPromptSettings {
  try {
    const value = raw ? JSON.parse(raw) : null;
    const awayHours = VIEWER_AWAY_HOURS.find(hours => hours === value?.awayHours) ?? 0;
    return { onOpen: value?.onOpen === true, awayHours };
  } catch {
    return { onOpen: false, awayHours: 0 };
  }
}

export function viewerPromptDue(settings: ViewerPromptSettings, opening: boolean, awaySince: number, now: number): boolean {
  return (opening && settings.onOpen) || (settings.awayHours > 0 && awaySince > 0 && now - awaySince >= settings.awayHours * 3_600_000);
}
