// A radio station card's heart: the station's own favourite state, saved through the same
// title watch endpoint as a title page or card menu, without opening the station's page.
import { isStationCard, msg } from '@vela/core';
import { useVela } from '@vela/core/react';
import { useState } from 'react';
import { Platform, type GestureResponderEvent, type ViewStyle } from 'react-native';
import { FocusPressable } from '../focus';
import { cancelLinkPress } from '../link-press';
import { useHost, type WidgetProps } from '../host';
import { Glyph, useInteraction } from './common/controls';
import { useLook } from './common/look';

export function CardFavorite({ ctx }: WidgetProps) {
  const card = ctx.card;
  const vela = useVela();
  const host = useHost();
  const look = useLook();
  const { state, handlers } = useInteraction();
  const [busy, setBusy] = useState(false);
  if (!card || !isStationCard(card) || host.env.favoritesAllowed === false) return null;
  if (Platform.OS !== 'web' || host.env.isTV === true) return null;
  if (card.viewerActions && !card.viewerActions.includes('favorite')) return null;

  const on = card.favorite === true;
  const label = msg(on ? 'cardMenu.removeFavourite' : 'cardMenu.addFavourite');
  const run = (event?: GestureResponderEvent) => {
    cancelLinkPress(event);
    if (busy) return;
    setBusy(true);
    void vela.catalogue.setTitleWatch(card.id, { favorite: !on }, card)
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  const lit = state.hover || state.focus;
  return (
    <FocusPressable
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      disabled={busy}
      testID={`favorite-${card.id}`}
      onPress={run}
      style={[
        look.box({
          width: '100%', height: '100%', 'align-items': 'center', 'justify-content': 'center',
          'border-radius': '999px', 'background-color': lit ? '$ui.controlHover' : 'rgba(0, 0, 0, 0.58)',
          border: '1px solid $ui.glassEdge',
        }),
        Platform.OS === 'web' ? ({ outlineStyle: 'none' } as unknown as ViewStyle) : null,
        state.pressed ? { opacity: 0.78, transform: [{ scale: 0.94 }] } : null,
        Platform.isTV ? { borderWidth: 2, borderColor: state.focus ? look.ui.ink : 'transparent' } : null,
        busy ? { opacity: 0.55 } : null,
      ]}
    >
      <Glyph symbol={on ? 'heart-fill' : 'heart'} size={18} color={on ? look.ui.accent : '#ffffff'} />
    </FocusPressable>
  );
}
