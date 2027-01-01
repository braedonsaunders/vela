import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Alert, Platform, ScrollView, View } from 'react-native';
import { msg } from '@vela/core';
import { Heading, Pill, Words } from './controls';
import { Dialog } from './dialog';
import { useLook } from './look';

function systemConfirm(title: string, message: string, action: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') return Promise.resolve(false);
    return Promise.resolve(window.confirm(message ? `${title}\n\n${message}` : title));
  }
  return new Promise(resolve => Alert.alert(title, message || undefined, [
    { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
    { text: action, style: 'destructive', onPress: () => resolve(true) },
  ], { cancelable: true, onDismiss: () => resolve(false) }));
}

type ConfirmAction = typeof systemConfirm;
type Confirmation = { title: string; message: string; action: string; settle(accepted: boolean): void };

export const ConfirmActionContext = createContext<ConfirmAction>(systemConfirm);
export const useConfirmAction = () => useContext(ConfirmActionContext);

/** Keep one confirmation in the app's overlay, even if it was opened by a route action. */
export function useConfirmationRequests(skinDialog: boolean) {
  const [request, setRequest] = useState<Confirmation | null>(null);
  const pending = useRef<Confirmation | null>(null);
  useEffect(() => () => {
    const previous = pending.current;
    pending.current = null;
    previous?.settle(false);
  }, []);
  const confirmAction = useCallback<ConfirmAction>((title, message, action) => {
    if (!skinDialog) return systemConfirm(title, message, action);
    return new Promise(resolve => {
      pending.current?.settle(false);
      const next: Confirmation = {
        title, message, action, settle(accepted) {
          if (pending.current === next) {
            pending.current = null;
            setRequest(null);
          }
          resolve(accepted);
        },
      };
      pending.current = next;
      setRequest(next);
    });
  }, [skinDialog]);
  return { request, confirmAction };
}

/** A confirmation drawn with the active skin, with the safe action preferred for remote focus. */
export function ConfirmDialog({ title, message, action, onCancel, onConfirm }: {
  title: string;
  message?: string;
  action: string;
  onCancel(): void;
  onConfirm(): void;
}) {
  const look = useLook('sheet');
  return (
    <Dialog label={title} width={400} onClose={onCancel}>
      {/* Android gives every scroll view a place in the focus order, so a question of one line has none. */}
      {message ? <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: look.sheetPx(10) }}>
        <Heading title={title} />
        <Words rows={{ 'font-size': '16px' }}>{message}</Words>
      </ScrollView> : <Heading title={title} />}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: look.sheetPx(12), flexShrink: 0 }}>
        <Pill label={msg('ui.cancel')} preferFocus onPress={onCancel} />
        <Pill label={action} onPress={onConfirm} />
      </View>
    </Dialog>
  );
}
