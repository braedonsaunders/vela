// A page of a plugin screen (the Sports game page), drawn from its document. Like a title page it
// opens over the page it came from: framed on desktop, web and tablets, the whole screen on a TV and
// a phone. Back, Menu and Escape close it; on the web so does a click on the dimmed page around it.
import { Redirect, useIsFocused, useLocalSearchParams } from 'expo-router';
import { backToOrigin, router } from '../../../src/router';
import { useCallback, useMemo } from 'react';
import { View } from 'react-native';
import { screenDocumentHref } from '@vela/core';
import { useVelaState } from '@vela/core/react';
import { SkinRoute, useReturnFocus } from '@vela/skin';
import { ScreenView } from '@vela/skin/src/screen/host';
import { useVela } from '../../../src/vela';
import { DetailSystemBars, ModalRouteFrame, useModalRoute } from '../../../src/modal-route';
import { useAppScreenActions } from '../../../src/screen-actions';
import { previewDocUrl, previewToken } from '../../../src/screen-preview';
import { screenLandingHref } from '../../../src/plugin-screens';

const PREVIEW_QUERY_KEYS = new Set(['screenPreview', 'previewDoc', 'previewFrame', 'tv']);

export default function ScreenPage() {
  const { id = '', page = '', ...rest } = useLocalSearchParams<{ id: string; page: string } & Record<string, string>>();
  const vela = useVela();
  const host = vela.host('screen', id, undefined, { modal: true });
  const focused = useIsFocused();
  const entry = useVelaState(state => state.home.value?.screens.find(screen => screen.id === id));
  const previewing = Boolean(previewToken() || previewDocUrl());
  const href = entry
    ? screenDocumentHref(entry.document.href, page)
    : previewing && id && page
      ? `/vela/v0/screens/${encodeURIComponent(id)}/pages/${encodeURIComponent(page)}/document`
      : '';
  // A Studio or `skin.ts serve` preview's query parameters belong to the preview address, not the page's.
  const params = useMemo(() => Object.fromEntries(Object.entries(rest).filter(([name, v]) => typeof v === 'string' && !PREVIEW_QUERY_KEYS.has(name))) as Record<string, string>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [JSON.stringify(rest)]);
  const landing = screenLandingHref(entry, page, rest);
  const back = useModalRoute(useCallback(() => backToOrigin(entry
    ? { pathname: '/screen/[id]', params: { id: entry.id } }
    : '/'), [entry]), !landing);
  const setParams = useCallback((next: Record<string, string>) => {
    router.setParams({ ...Object.fromEntries(Object.keys(params).map(name => [name, undefined])), ...next });
  }, [params]);
  const actions = useAppScreenActions({ host, back, setParams });
  useReturnFocus(focused && !landing);
  if (landing) return <Redirect href={landing} />;
  if (!host || !id || !page || !href) return <View style={{ flex: 1 }} />;
  return (
    <DetailSystemBars>
      <ModalRouteFrame active={focused} still={host.env.still} entry={href} ready>
        <SkinRoute node={host.doc.pluginPage} host={{
          ...host,
          dispatch: (action, arg) => action === 'back' || (action === 'close' && !arg) ? back() : host.dispatch(action, arg),
          children: <ScreenView target={{ kind: 'screen', id, page }} href={href} params={params} host={host} active={focused} actions={actions} />,
        }} />
      </ModalRouteFrame>
    </DetailSystemBars>
  );
}
