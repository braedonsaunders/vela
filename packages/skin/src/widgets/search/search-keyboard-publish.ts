export const SEARCH_KEYBOARD_PAUSE_MS = 500;

export function searchKeyboardPublish(initial: string, onPublish: (text: string) => void) {
  let draft = initial;
  let published = initial;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const publish = () => {
    if (draft === published) return;
    published = draft;
    onPublish(draft);
  };
  const dispose = () => {
    closed = true;
    clearTimeout(timer);
  };

  return {
    edit(text: string) {
      if (closed || draft === text) return;
      draft = text;
      clearTimeout(timer);
      if (draft !== published) timer = setTimeout(publish, SEARCH_KEYBOARD_PAUSE_MS);
    },
    finish(onFinish: (text: string) => void) {
      if (closed) return;
      dispose();
      publish();
      onFinish(draft);
    },
    dispose,
  };
}
