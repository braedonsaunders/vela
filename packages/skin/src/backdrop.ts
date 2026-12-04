interface Size { width: number; height: number }

/** A cover crop magnifies the source along whichever axis needs the most enlargement. */
export function backdropTreatment(source: Size, frame: Size) {
  if (source.width <= 0 || source.height <= 0 || frame.width <= 0 || frame.height <= 0) return undefined;
  const scale = Math.max(frame.width / source.width, frame.height / source.height);
  if (scale < 2) return undefined;
  const strength = Math.min(1, (scale - 2) / 3);
  return { blurRadius: Math.round(3 + strength * 3), opacity: 0.16 + strength * 0.14 };
}
