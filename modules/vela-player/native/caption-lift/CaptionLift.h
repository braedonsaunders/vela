#ifndef VELA_CAPTION_LIFT_H
#define VELA_CAPTION_LIFT_H

#include <math.h>
#include <stdbool.h>
#include <stddef.h>

typedef struct {
  double left, top, right, bottom;
  bool forced;
} VelaCaptionBox;

static inline bool velaCaptionOverlaps(const VelaCaptionBox box, const VelaCaptionBox band) {
  return fmin(box.right, band.right) > fmax(box.left, band.left) &&
         fmin(box.bottom, band.bottom) > fmax(box.top, band.top);
}

static inline bool velaCaptionMoves(VelaCaptionBox box, VelaCaptionBox band, double anchorTop) {
  return !box.forced && box.bottom > anchorTop && velaCaptionOverlaps(box, band);
}

// The lowest cue anchors its overlapping, unforced pieces. Preserve the group geometry and
// stop at the screen edge or one pixel before a stationary sign.
static inline void velaCaptionBitmapLifts(const VelaCaptionBox *boxes, size_t count,
                                         VelaCaptionBox band, double ceiling, double pixel,
                                         double *lifts) {
  const VelaCaptionBox *anchor = NULL;
  for (size_t i = 0; i < count; ++i) {
    lifts[i] = 0;
    const VelaCaptionBox *box = &boxes[i];
    if (!velaCaptionOverlaps(*box, band)) continue;
    if (!anchor || box->bottom > anchor->bottom ||
        (box->bottom == anchor->bottom && (box->top < anchor->top ||
         (box->top == anchor->top && box->left <= anchor->left)))) {
      anchor = box;
    }
  }
  if (!anchor || anchor->forced) return;

  double distance = anchor->bottom - band.top;
  for (size_t i = 0; i < count; ++i) {
    const VelaCaptionBox box = boxes[i];
    if (!velaCaptionMoves(box, band, anchor->top)) continue;
    distance = fmin(distance, box.top - ceiling);
    for (size_t j = 0; j < count; ++j) {
      const VelaCaptionBox other = boxes[j];
      if (other.left >= other.right || other.top >= other.bottom ||
          other.top >= box.bottom || fmin(other.right, box.right) < fmax(other.left, box.left) ||
          velaCaptionMoves(other, band, anchor->top)) continue;
      distance = fmin(distance, box.top - other.bottom - pixel);
    }
  }

  for (size_t i = 0; i < count; ++i) {
    if (velaCaptionMoves(boxes[i], band, anchor->top)) lifts[i] = fmax(0, distance);
  }
}
#endif
