/** Reserve the scaled line's full height while leaving font scaling to the text component. */
export function searchLineBox(fontSize: number, fontScale: number, maxFontSizeMultiplier = 0) {
  const lineHeight = Math.ceil(fontSize * 1.3);
  const scale = maxFontSizeMultiplier > 0 ? Math.min(fontScale, maxFontSizeMultiplier) : fontScale;
  return { lineHeight, height: Math.ceil(lineHeight * scale), includeFontPadding: false };
}
