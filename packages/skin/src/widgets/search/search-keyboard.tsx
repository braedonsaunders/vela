import { useLayoutEffect, useRef, useState } from 'react';
import { TvKeyboard, type TvKeyboardProps } from '../common/tv-keyboard';
import { searchKeyboardPublish } from './search-keyboard-publish';

type SearchKeyboardProps = Omit<TvKeyboardProps, 'kind' | 'onChangeText' | 'onDone' | 'onClose'> & {
  onPublish(value: string): void;
  onDone(value: string): void;
  onClose(): void;
};

/** Publishing on every key redraws the results and shell behind the sheet, making slow TV
 * boxes drop key presses. Keep edits local until the viewer pauses or closes the keyboard. */
export function SearchKeyboard({ value, onPublish, onDone, onClose, ...props }: SearchKeyboardProps) {
  // The opening value seeds this draft. Later query echoes may be older than the latest edit.
  const initial = useRef(value);
  const [draft, setDraft] = useState(initial.current);
  const publish = useRef(onPublish);
  useLayoutEffect(() => { publish.current = onPublish; }, [onPublish]);
  const controller = useRef<ReturnType<typeof searchKeyboardPublish> | undefined>(undefined);
  useLayoutEffect(() => {
    const active = searchKeyboardPublish(initial.current, text => publish.current(text));
    controller.current = active;
    return active.dispose;
  }, []);

  return <TvKeyboard {...props} kind="search" value={draft} onChangeText={text => {
    controller.current?.edit(text);
    setDraft(text);
  }} onDone={() => controller.current?.finish(onDone)} onClose={() => controller.current?.finish(onClose)} />;
}
