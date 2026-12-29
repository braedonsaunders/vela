import { useState, type ReactNode, type RefObject } from 'react';
import Animated from 'react-native-reanimated';
import { web } from '../../../render-shared';
import { tvCanvasScale } from '../../../tv-scale';
import { tvInterfaceMultiplier } from '../../../tv-pixel-scale';
import { useHost } from '../../../host';
import { animation } from '../../../motion';
import { isTvFormFactor } from '../../../tv-focus';
import { HORIZON_MOTION } from '../horizon-motion';
import { useAuthLayout } from '../layout-context';
import { useStage } from '../stage';
import { Rise, StepFrame, useStepIndex } from '../step';
import { PlexMark } from './plex-mark';
// Linking a Plex server: a PIN entered at plex.tv/link (one tile per character), then the
// account's servers to choose from, the recommended one marked. Only the chosen server's own
// token is kept (the session store's concern); this view only starts, chooses and cancels.
import { Linking, View, type ViewStyle } from 'react-native';
import { msg } from '@vela/core';
import {
  APressable,
  Alert,
  CodeTiles,
  NO_RING,
  overlaid,
  Pill,
  useInteraction,
  Waiting,
  Words,
} from '../../common/controls';
import { useLook } from '../../common/look';
import { QrCode } from '../../common/qr-code';
import type { PlexChoice, PlexLink } from './model';
import { ProfilePicker } from './profile-picker';
export { nextProfilePin, profileGridColumns, profileInitials } from './plex-profile';

export function PlexStep({
  title,
  subtitle,
  link,
  busy,
  starting,
  error,
  onStart,
  onChoose,
  onChooseProfile,
  onPassword,
  backRef,
  onCancel,
}: {
  title: string;
  subtitle: string;
  link: PlexLink | null;
  busy: boolean;
  /** A code was asked for and has not arrived yet. */
  starting: boolean;
  error: string;
  onStart(): void;
  onChoose(id: string): void;
  onChooseProfile?(id: string, pin?: string): Promise<unknown>;
  onCancel(): void;
  backRef?: RefObject<(() => void) | null>;
  /** After a refusal: sign in to this server with a username and password instead. */
  onPassword?(): void;
}) {
  const layout = useAuthLayout();
  const immersive = useStage()?.immersive;
  const tv = isTvFormFactor();
  const waiting = starting || link?.state === 'waiting';
  const failure = error ? <Alert>{error}</Alert> : null;
  if (waiting && !starting && link && !link.code) {
    // A browser signs in through Plex's own window (no code to type): say where the viewer is needed.
    return <StepFrame title={title} align="centre" body={<View style={{ gap: layout?.tight ? 14 : 20, alignItems: 'center' }}>
      <Rise index={2}><Words rows={{ 'font-size': '17px', 'line-height': '1.45', color: '$ui.inkSecondary' }} style={{ textAlign: 'center' }}>{msg('connect.plex.approveWindow')}</Words></Rise>
      <Rise index={3}><Waiting>{msg('connect.plex.waiting')}</Waiting></Rise>
    </View>} actions={<Pill label={msg('connect.plex.reopenWindow')} testID="plex-reopen" height={(layout?.controlHeight ?? 56) - 6} onPress={onStart} />} />;
  }
  if (waiting) {
    const approvalUrl = link?.approvalUrl;
    const height = layout?.controlHeight ?? 56;
    const entryLine = link?.code
      ? <LinkLine url={link.linkUrl} alternate={!!approvalUrl} />
      : <Words rows={{ 'font-size': '17px', color: '$ui.inkSecondary' }}>{msg('connect.plex.askingCode')}</Words>;
    const tiles = <>
      <CodeGlow />
      {link?.code ? <CodeTiles code={link.code} testID="plex-code" large /> : <GhostTiles />}
    </>;
    return <StepFrame title={title} align="centre" body={<View style={{ gap: layout?.tight ? 14 : 22, alignItems: 'center' }}>
      {approvalUrl && tv ? <>
        <Rise index={2}><Words rows={{ 'font-size': '17px', color: '$ui.inkSecondary' }} style={{ textAlign: 'center' }}>{msg('connect.plex.scanOrEnter')}</Words></Rise>
        <PlexCodeRow url={approvalUrl}>{tiles}</PlexCodeRow>
      </> : <>
        {approvalUrl ? <PlexApprovalButton url={approvalUrl} height={height} /> : null}
        <Rise index={2}>{entryLine}</Rise>
        <View style={{ width: '100%', alignItems: 'center' }}>{tiles}</View>
      </>}
      <Rise index={4}><Waiting>{msg('connect.plex.waiting')}</Waiting></Rise>
      {failure}
    </View>} actions={!approvalUrl && link?.linkUrl && !tv
      ? <Pill label={msg('connect.plex.openLink')} testID="plex-open-link" height={height} onPress={() => void Linking.openURL(link.linkUrl)} />
      : undefined} />;
  }
  if (link?.state === 'profiles') {
    if (immersive) return <ProfilePicker tv backRef={backRef} onBack={onCancel} error={error}
      profiles={link.profiles ?? []} busy={busy} onChoose={onChooseProfile ?? (async () => {})} />;
    return <StepFrame title={title} body={<><ProfilePicker labelled={false} backRef={backRef} profiles={link.profiles ?? []} busy={busy} onChoose={onChooseProfile ?? (async () => {})} />{failure}</>} />;
  }
  if (link?.state === 'linked') {
    return <StepFrame title={title} subtitle={subtitle} body={<>
      {link.choices.length === 0 ? <FindingServers /> : <PlexChoices choices={link.choices} busy={busy} onChoose={onChoose} />}
      {failure}
    </>} />;
  }
  const height = layout?.controlHeight ?? 56;
  if (link?.state === 'expired' || link?.state === 'failed' || error) {
    // A failure is its own step: what happened, in words, and the ways on from it.
    const why = error || link?.error || (link?.state === 'expired' ? msg('connect.plex.expired') : msg('connect.plex.failed'));
    // An expired code is said by the title and its line; anything else needs its own words.
    return <StepFrame title={title} subtitle={subtitle} align="centre" body={link?.state === 'expired' && !error ? undefined : <Alert>{why}</Alert>} actions={<>
      <Pill primary preferFocus label={msg(link?.state === 'expired' ? 'connect.plex.newCode' : 'connect.plex.retry')} onPress={onStart} disabled={busy} busy={busy} testID="plex-start" height={height}><PlexMark /></Pill>
      {onPassword ? <Pill label={msg('connect.plex.usePassword')} testID="plex-use-password" height={height - 6} disabled={busy} onPress={onPassword} /> : null}
    </>} />;
  }
  return <StepFrame title={title} subtitle={subtitle} actions={<Pill primary preferFocus label={msg('connect.plex.start')} onPress={onStart} disabled={busy} busy={busy} testID="plex-start" height={height} />} />;
}

function PlexApprovalButton({ url, height }: { url: string; height: number }) {
  const [failed, setFailed] = useState(false);
  const open = () => {
    setFailed(false);
    void Linking.openURL(url).catch(() => setFailed(true));
  };
  return <View style={{ width: '100%', gap: 8 }}>
    <Pill primary label={msg('connect.plex.openApproval')} testID="plex-open-approval" height={height} onPress={open}><PlexMark /></Pill>
    {failed ? <Alert>{msg('connect.plex.openApprovalFailed')}</Alert> : null}
  </View>;
}

/** The code and its QR as one centred group. The QR is large enough to scan from a sofa. */
function PlexCodeRow({ url, children }: { url: string; children: ReactNode }) {
  const { viewport } = useHost();
  const look = useLook();
  const layout = useAuthLayout();
  const scale = tvCanvasScale(viewport.height);
  const size = Math.round(Math.min(340, 300 * tvInterfaceMultiplier(viewport.tvInterfaceSize)) * scale);
  return <View style={{ width: '100%', maxWidth: layout?.contentWidth, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 44 * scale }}>
    <View style={look.box({ width: '290px', 'flex-shrink': '1' })}>{children}</View>
    <View testID="plex-approval-qr" pointerEvents="none" style={{ flexShrink: 0, borderRadius: 14 * scale, overflow: 'hidden' }}>
      <QrCode url={url} pixels={size} label={msg('connect.plex.qrLabel')} />
    </View>
  </View>;
}

/** A pool of light under the code, breathing while it waits to be entered. */
function CodeGlow() {
  const look = useLook();
  const host = useHost();
  const preset = host.doc.motion.velaCodeGlow ?? HORIZON_MOTION.velaCodeGlow;
  return <Animated.View pointerEvents="none" style={[look.box({
    position: 'absolute', left: '-10%', right: '-10%', top: '30%', height: '120px',
    'background-image': 'radial-gradient(ellipse 50% 50% at 50% 50%, #e8a06355 0%, #e8a06300 100%)',
  }), animation(preset, host.doc.keyframes, look.still, 0) as ViewStyle]} />;
}

/** Where the code will be, before Plex has sent it. */
function GhostTiles() {
  const look = useLook();
  const host = useHost();
  const preset = host.doc.motion.velaGhostRow ?? HORIZON_MOTION.velaGhostRow;
  return <View style={{ flexDirection: 'row', gap: 10, justifyContent: 'center', width: '100%' }}>
    {[0, 1, 2, 3].map(i => <Animated.View key={i} style={[look.box({ flex: '1', 'max-width': '64px', height: '82px', 'border-radius': '18px', 'background-color': '$ui.control', border: '1px solid $ui.glassEdge' }),
      animation({ ...preset, delay: i * 140 }, host.doc.keyframes, look.still, 0) as ViewStyle]} />)}
  </View>;
}

/** Linked, the account's servers not listed yet: their places breathing on the water. */
function FindingServers() {
  const look = useLook();
  const host = useHost();
  const from = useStepIndex();
  const preset = host.doc.motion.velaGhostRow ?? HORIZON_MOTION.velaGhostRow;
  return <View style={{ gap: 10 }}>
    <Rise index={from} style={{ alignItems: 'center', paddingBottom: 4 }}><Waiting>{msg('connect.plex.finding')}</Waiting></Rise>
    {[0, 1].map(i => <Rise key={i} index={from + 1 + i}>
      <Animated.View style={[look.box({ height: '68px', 'border-radius': '18px', 'background-color': '$ui.control', border: '1px solid $ui.glassEdge', padding: '14px 18px', gap: '8px' }),
        animation({ ...preset, delay: i * 260 }, host.doc.keyframes, look.still, 0) as ViewStyle]}>
        <View style={look.box({ width: i ? '46%' : '58%', height: '14px', 'border-radius': '7px', 'background-color': '$ui.skeletonLight' })} />
        <View style={look.box({ width: i ? '30%' : '38%', height: '10px', 'border-radius': '5px', 'background-color': '$ui.skeleton' })} />
      </Animated.View>
    </Rise>)}
  </View>;
}

function PlexChoices({ choices, busy, onChoose }: { choices: PlexChoice[]; busy: boolean; onChoose(id: string): void }) {
  const from = useStepIndex();
  return <View style={{ gap: 10 }}>
    {choices.map((choice, i) => <Rise key={choice.id} index={from + i}><Choice choice={choice} busy={busy} onChoose={onChoose} /></Rise>)}
  </View>;
}

/** "Enter this code at plex.tv/link": a link where a browser can open it, the address on a TV. */
function LinkLine({ url, alternate }: { url: string; alternate: boolean }) {
  const look = useLook();
  const { state, handlers } = useInteraction();
  const canOpen = !isTvFormFactor();
  const rows = { 'font-size': '17px', 'font-weight': '650' };
  return (
    <View
      style={{ flexDirection: 'row', gap: 6, alignItems: 'baseline', justifyContent: 'center', flexWrap: 'wrap' }}
    >
      <Words rows={{ 'font-size': '17px', color: '$ui.inkSecondary' }}>
        {msg(alternate ? 'connect.plex.orEnterAt' : 'connect.plex.enterAt')}
      </Words>
      {canOpen ? (
        <APressable
          onPress={web ? undefined : () => Linking.openURL(url)}
          accessibilityRole="link"
          {...(web ? { href: url, hrefAttrs: { target: '_blank', rel: 'noreferrer' } } : {})}
          testID="plex-link"
          {...handlers}
          style={[
            look.box(
              overlaid({ 'border-radius': '4px' }, state, { focus: { 'box-shadow': '0px 0px 0px 2px $ui.accent' } }),
            ),
            NO_RING,
          ]}
        >
          <Words rows={rows} style={{ textDecorationLine: 'underline' }}>
            {msg('connect.plex.linkLabel')}
          </Words>
        </APressable>
      ) : (
        <Words rows={rows}>{msg('connect.plex.linkLabel')}</Words>
      )}
    </View>
  );
}

function Choice({ choice, busy, onChoose }: { choice: PlexChoice; busy: boolean; onChoose(id: string): void }) {
  const look = useLook();
  const { state, handlers } = useInteraction();
  const rows = overlaid(
    {
      'min-height': '68px',
      padding: '12px 18px',
      'border-radius': '18px',
      border: '1px solid $ui.glassEdge',
      'background-color': '$ui.control',
      transition: 'background-color 180ms linear',
    },
    state,
    { hover: { 'background-color': '$ui.controlHover' }, focus: { 'box-shadow': '0px 0px 0px 2px $ui.accent' } },
    busy,
  );
  return (
    <APressable
      onPress={() => onChoose(choice.id)}
      disabled={busy}
      accessibilityRole="button"
      testID={`plex-server-${choice.id}`}
      style={[look.box(rows), { flexDirection: 'row', alignItems: 'center', gap: 12 }, NO_RING]}
      {...handlers}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Words rows={{ 'font-size': '17px', 'font-weight': '600' }} lines={1}>
          {choice.name}
        </Words>
        <Words rows={{ 'font-size': '13px', color: '$ui.inkQuiet' }} lines={1}>
          {choice.connectionLabel}
        </Words>
      </View>
      {choice.recommended ? (
        <View style={look.box({ padding: '4px 8px', 'border-radius': '6px', 'background-color': '$ui.accent' })}>
          <Words
            rows={{ 'font-size': '12px', 'font-weight': '650', 'letter-spacing': '0.06em', color: '$ui.onAccent' }}
            maxScale={1.15}
          >
            {msg('connect.plex.recommended')}
          </Words>
        </View>
      ) : null}
    </APressable>
  );
}
