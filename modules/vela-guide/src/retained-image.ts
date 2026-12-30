/** A keyed view owns its image until removal. Hiding a React Activity only
 * disconnects the subscriber, so its next render can still use the same image. */
export function retainedImage<T extends { release(): void }>(load: () => Promise<T>) {
  let image: T | undefined;
  let pending = false;
  let disposed = false;
  let publish: ((image: T) => void) | undefined;

  return {
    connect(update: (image: T) => void): () => void {
      publish = update;
      if (image) update(image);
      else if (!pending && !disposed) {
        pending = true;
        void load().then(loaded => {
          pending = false;
          if (disposed) loaded.release();
          else {
            image = loaded;
            publish?.(loaded);
          }
        }, () => { pending = false; });
      }
      return () => { if (publish === update) publish = undefined; };
    },
    dispose(): void {
      disposed = true;
      publish = undefined;
      const previous = image;
      image = undefined;
      // Let the removal commit finish using the previous native props.
      if (previous) void Promise.resolve().then(() => previous.release());
    },
  };
}
