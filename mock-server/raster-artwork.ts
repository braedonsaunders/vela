import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

const cacheRevision = 'jpeg-v1';

/** Store complete encodes so that concurrent requests and subsequent lab runs reuse them. */
export function rasterArtworkCache(directory: string) {
  const pending = new Map<string, Promise<void>>();
  let prepare: Promise<unknown> | undefined;
  let tail = Promise.resolve();
  return async (svg: string) => {
    const hash = Bun.hash(svg);
    const path = join(directory, `${cacheRevision}-${hash.toString(16)}.jpg`);
    const file = Bun.file(path);
    if (await file.exists()) return file;
    if (!pending.has(path)) {
      const work = tail.then(async () => {
        if (await file.exists()) return;
        await (prepare ??= mkdir(directory, { recursive: true }));
        const { default: sharp } = await import('sharp');
        const { data, info } = await sharp(Buffer.from(svg)).flatten({ background: '#101b25' })
          .toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
        // Keep the existing illustration and give its gradients camera-like luma variation.
        // Real poster encodes aren't a few flat vector fills at every requested width.
        let seed = Number(hash & 0xffffffffn);
        for (let i = 0; i < data.length; i += info.channels) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          const grain = Math.round(((seed >>> 26) - 32) * 0.60);
          for (let c = 0; c < info.channels; c++) {
            data[i + c] = Math.max(0, Math.min(255, data[i + c]! + grain));
          }
        }
        const temp = `${path}.${process.pid}.tmp`;
        try {
          await sharp(data, { raw: info }).jpeg({ quality: 85 }).toFile(temp);
          await rename(temp, path);
        } finally {
          await rm(temp, { force: true });
        }
      }).finally(() => pending.delete(path));
      pending.set(path, work);
      tail = work.catch(() => {});
    }
    await pending.get(path);
    return Bun.file(path);
  };
}
