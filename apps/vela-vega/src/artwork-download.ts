export const maxArtworkBytes = 2 * 1024 * 1024;

type NativeBlob = Blob & { close?(): void };

/** Keep download data in the SDK's native Blob store until its size is known. */
function downloadArtwork(uri: string, headers: Record<string, string> | undefined, signal: AbortSignal): Promise<NativeBlob | null> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(null);
    const request = new XMLHttpRequest();
    request.open('GET', uri);
    request.responseType = 'blob';
    for (const [name, value] of Object.entries(headers ?? {})) request.setRequestHeader(name, value);

    const finish = (blob: NativeBlob | null) => {
      signal.removeEventListener('abort', abort);
      request.onreadystatechange = request.onprogress = request.onload = request.onerror = request.onabort = null;
      resolve(blob);
    };
    const abort = () => {
      finish(null);
      request.abort();
    };
    signal.addEventListener('abort', abort, { once: true });
    request.onreadystatechange = () => {
      if (request.readyState !== 2) return;
      if (request.status < 200 || request.status >= 300 || Number(request.getResponseHeader('Content-Length')) > maxArtworkBytes) abort();
    };
    request.onprogress = ({ loaded }) => {
      if (loaded > maxArtworkBytes) abort();
    };
    request.onload = () => {
      const blob: NativeBlob | null = request.response;
      if (request.status >= 200 && request.status < 300 && blob && blob.size > 0 && blob.size <= maxArtworkBytes) finish(blob);
      else {
        blob?.close?.();
        finish(null);
      }
    };
    request.onerror = request.onabort = () => finish(null);
    try {
      request.send();
    } catch {
      finish(null);
    }
  });
}

export async function readSurfaceArtwork(uri: string, headers: Record<string, string> | undefined, signal: AbortSignal): Promise<string> {
  const blob = await downloadArtwork(uri, headers, signal);
  if (!blob) return '';
  try {
    if (signal.aborted) return '';
    // Vega's readAsDataURL base64-encodes in the SDK, avoiding a JS byte array
    // and an intermediate binary string for every poster.
    return await new Promise(resolve => {
      const reader = new FileReader();
      const finish = (data: string) => {
        signal.removeEventListener('abort', abort);
        resolve(data);
      };
      const abort = () => {
        finish('');
        reader.abort();
      };
      signal.addEventListener('abort', abort, { once: true });
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        finish(result.slice(result.indexOf(',') + 1));
      };
      reader.onerror = reader.onabort = () => finish('');
      try {
        reader.readAsDataURL(blob);
      } catch {
        finish('');
      }
    });
  } finally {
    blob.close?.();
  }
}
