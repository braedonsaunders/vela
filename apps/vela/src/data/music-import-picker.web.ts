import type { PickedPlaylistImportFile, PlaylistImportFormat } from '@vela/core';

const accept: Record<PlaylistImportFormat, string> = {
  m3u: '.m3u,.m3u8,text/plain,audio/x-mpegurl',
  csv: '.csv,text/csv',
  json: '.json,application/json',
};

export const pickMusicImportFiles = typeof document === 'undefined' ? undefined
  : (formats: readonly PlaylistImportFormat[]) => new Promise<PickedPlaylistImportFile[]>(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = formats.map(format => accept[format]).join(',');
    input.onchange = () => resolve(Array.from(input.files ?? [], file => ({
      name: file.name,
      size: file.size,
      readText: () => file.text(), // Blob.text() decodes UTF-8 regardless of the file's MIME type.
    })));
    input.oncancel = () => resolve([]);
    input.click();
  });
