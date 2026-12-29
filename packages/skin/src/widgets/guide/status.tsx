// The guide's honest states: loading, failed (with Try again), no channels, nothing matching.
import { useContext } from 'react';
import { Platform, View } from 'react-native';
import { RegisterSectionEntry } from '../../focus-boundary';
import { ContentLoader } from '../common/loading';
import { msg } from '@vela/core';
import type { GuideLook } from './look';
import { Line, Press } from './parts';

interface StatusProps {
  look: GuideLook;
  text: string;
  busy?: boolean;
  /** A button under the text: Try again by default. */
  onRetry?: () => void;
  action?: string;
  sectionEntry?: boolean;
}

export function GuideStatus({ look, text, busy, onRetry, action, sectionEntry }: StatusProps) {
  const register = useContext(RegisterSectionEntry);
  const loadingEntry = busy && sectionEntry ? register : null;
  return (
    <View
      ref={loadingEntry}
      focusable={loadingEntry ? true : undefined}
      tabIndex={Platform.OS === 'web' && loadingEntry ? 0 : undefined}
      accessibilityLabel={busy ? text : undefined}
      accessibilityRole={busy ? 'progressbar' : undefined}
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 14,
        padding: 32,
        backgroundColor: look.page,
      }}
    >
      {busy ? <ContentLoader /> : null}
      {!busy && <Line look={look} size={17} color={look.inkSecondary} lines={0} style={{ textAlign: 'center' }}>
        {text}
      </Line>}
      {onRetry ? (
        <Press
          sectionEntry={sectionEntry}
          label={action ?? msg('ui.tryAgain')}
          onPress={onRetry}
          style={({ hovered, focused }) => ({
            height: 42,
            paddingHorizontal: 20,
            justifyContent: 'center',
            borderRadius: look.radiusControl,
            borderWidth: 1,
            borderColor: hovered ? look.edgeStrong : look.edge,
            backgroundColor: look.control,
            boxShadow: focused ? `0px 0px 0px 2px ${look.page}, 0px 0px 0px 4px ${look.accent}` : undefined,
          })}
        >
          <Line look={look} size={14}>
            {action ?? msg('ui.tryAgain')}
          </Line>
        </Press>
      ) : null}
    </View>
  );
}
