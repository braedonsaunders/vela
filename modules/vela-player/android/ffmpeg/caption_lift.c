#include <jni.h>
#include <stdlib.h>
#include "../../ios/CaptionLift/CaptionLift.h"

// Media3 bitmap cues expose their bounds but do not carry a per-cue forced flag.
JNIEXPORT void JNICALL
Java_app_ether_vela_player_BitmapCaptionLift_apply(JNIEnv *env, jclass cls, jintArray bounds,
                                                jint width, jint height, jint edge) {
  (void)cls;
  size_t count = (size_t)(*env)->GetArrayLength(env, bounds) / 4;
  VelaCaptionBox *boxes = calloc(count, sizeof(*boxes));
  double *lifts = calloc(count, sizeof(*lifts));
  if (!boxes || !lifts) goto cleanup;
  jint *values = (*env)->GetIntArrayElements(env, bounds, NULL);
  if (!values) goto cleanup;
  for (size_t i = 0; i < count; ++i) {
    const jint *box = values + i * 4;
    boxes[i] = (VelaCaptionBox){box[0], box[1], box[2], box[3], false};
  }
  velaCaptionBitmapLifts(boxes, count, (VelaCaptionBox){0, edge, width, height, false}, 0, 1, lifts);
  for (size_t i = 0; i < count; ++i) {
    values[i * 4 + 1] -= (jint)lifts[i];
    values[i * 4 + 3] -= (jint)lifts[i];
  }
  (*env)->ReleaseIntArrayElements(env, bounds, values, 0);
cleanup:
  free(boxes);
  free(lifts);
}
