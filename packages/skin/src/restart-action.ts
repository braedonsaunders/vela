import { actionCircleRows } from './control-height';
import { phone } from './resolve/vela-base/look';
import type { ViewStyle } from 'react-native';
import type { RNode } from './resolve';
import type { Css } from './translate';
import { accessor, detailPlaybackCard, type Ctx, type Env } from './vocabulary';

type Box = Extract<RNode, { kind: 'box' }>;

export function restartPlaybackArg(arg: string, { heroAct, card }: Ctx, detail: Env['detail']): string | undefined {
  const [id, source = '', audio = '', start] = arg.split('|');
  if (!id || start !== undefined) return;
  const target = detail && detailPlaybackCard(detail);
  const resumable = (heroAct?.targetId === id && heroAct.progress > 0)
    || (card?.id === id && card.progressSeconds > 0)
    || (target?.id === id && (target.progressSeconds > 0
      || (detail?.title[0]?.id === id && detail.resumeSeconds > 0)));
  if (resumable) return `${id}|${source}|${audio}|0`;
}

export function shouldReflowTitleActions(width: number, fontScale: number): boolean {
  return width < 600 && fontScale >= 1.5;
}

/** Title toolbars fit their controls on one line at wide sizes. */
export function titleActionWrap(compact: boolean, largeText: boolean): 'wrap' | 'nowrap' {
  return compact || largeText ? 'wrap' : 'nowrap';
}

/** Keep the single-line corner size as an action grows to hold wrapped labels. */
export function reflowTitleActionStyle(style: ViewStyle): ViewStyle {
  const minHeight = Math.max(44, Number(style.height) || 0, Number(style.minHeight) || 0);
  const result = {
    ...style, width: '100%', maxWidth: '100%', minWidth: 0, height: undefined, minHeight,
    flexBasis: 'auto', flexGrow: 0, flexShrink: 0, marginLeft: 0, marginRight: 0,
    paddingTop: Math.max(8, Number(style.paddingTop) || 0),
    paddingBottom: Math.max(8, Number(style.paddingBottom) || 0),
  } satisfies ViewStyle;
  const corners = ['borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius'] as const;
  for (const corner of corners) {
    const radius = style[corner];
    if (typeof radius === 'number') result[corner] = Math.min(radius, minHeight / 2);
  }
  return result;
}

const actionDetail = accessor('heroAct.actionDetail');
const hasProgress = accessor('heroAct.hasProgress');

export function heroResumeDetail(node: Extract<RNode, { kind: 'text' }>): boolean {
  return !!actionDetail && typeof node.text !== 'string' && node.text.parts.includes(actionDetail);
}

export function hasHeroResumeDetail(node: RNode): boolean {
  if (node.base.style.display === 'none') return false;
  if (node.kind === 'text') return heroResumeDetail(node);
  return node.kind === 'box' && node.children.some(hasHeroResumeDetail);
}

/** Treat the authored height as a minimum so the scaled lines and their padding fit together. */
export function growHeroResume(rows: Css): void {
  if (rows.height && rows.height !== 'auto') {
    rows['min-height'] = rows['min-height'] ? `max(${rows['min-height']}, ${rows.height})` : rows.height;
    delete rows.height;
  }
}

export function heroResumePadding(style: ViewStyle): ViewStyle {
  const vertical = (padding: ViewStyle['paddingTop']) => Math.max(6, typeof padding === 'number' ? padding : 0);
  return { paddingTop: vertical(style.paddingTop), paddingBottom: vertical(style.paddingBottom) };
}

/** Time remaining may wrap, and the decorative track beside it gives up its room first: sharing even
 * a point of shortfall with the label cut "Resume" to "Resu…". */
export function fitHeroResumePart(node: Box, rows: Css): void {
  const track = node.when.some(test => test.read === hasProgress && test.is === 'set' && !test.not);
  if (track || hasHeroResumeDetail(node)) {
    rows['flex-shrink'] = track ? '1000' : '1';
    rows['min-width'] = '0px';
  }
}

/** A phone hero's Resume beside Restart's 44px mark: `pair` holds the two, `resume` holds Resume.
 * Resume keeps its own width (a basis of 0 collapsed it to nothing wherever the pair sized to its
 * content) and takes the room left over. In a column of hero actions the pair spans the column; in
 * a row of them (Late Night's, wrapping) it grows into the line's spare room, and the next action
 * moves to a line of its own when Resume and the mark already fill this one. */
export function heroResumeLayout(parent: 'row' | 'column', gap = 8): { pair: ViewStyle; resume: ViewStyle } {
  const pair: ViewStyle = { flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch', gap };
  return {
    pair: parent === 'row' ? { ...pair, flexGrow: 1, flexShrink: 1, minWidth: 0 } : pair,
    resume: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  };
}

/** Reuse the skin's title secondary action, without requiring an available trailer. */
export function secondaryPlayAction(root: RNode | undefined): Box | undefined {
  if (root?.kind === 'repeat' && root.over === 'detail.trailers') return secondaryPlayAction(root.item);
  if (root?.kind !== 'box') return undefined;
  if (root.press?.action === 'playExtra') return root;
  for (const child of root.children) {
    const found = secondaryPlayAction(child);
    if (found) return found;
  }
  return undefined;
}

const drawn = (node: RNode): boolean => node.kind !== 'box' || node.children.some(drawn);

/** `compact` draws the restart mark alone in a 44px circle, for a row with no room for words, or in a
 * square where the skin's own buttons are square. */
export function restartAction(primary: Box, secondary: Box | undefined, arg: string, label: string, compact = false, heroTemplate?: Box): Box {
  // Authored hero controls choose their own compact layout. Playback and the
  // accessible name always come from the same host decision as the default.
  if (heroTemplate) return {
    ...heroTemplate, when: [], disabled: undefined, label, press: { action: 'play', arg },
    children: heroTemplate.children.map(child => child.kind === 'text' ? { ...child, text: label } : child),
  };
  const template = secondary ?? primary;
  let labelled = false;
  const content = (node: RNode): RNode[] => {
    if (node.kind === 'text') {
      if (labelled) return [];
      labelled = true;
      return [{ ...node, when: [], text: label }];
    }
    if (node.kind !== 'box') return [{ ...node, when: [] }];
    // A box with no words or marks in it is decoration, such as the primary's progress track:
    // a restart starts from nothing, so it draws none.
    const children = node.children.flatMap(content);
    return children.some(drawn) ? [{ ...node, when: [], children }] : [];
  };
  // Restart stands beside the primary action, so it has that button's corners.
  const radius = primary.base.style['border-radius'] ?? template.base.style['border-radius'] ?? '9999px';
  const restart: Box = { ...template, id: undefined, testId: undefined, motion: undefined, stagger: undefined,
    when: [], disabled: undefined, states: [], label, press: { action: 'play', arg },
    base: { ...template.base, style: { ...template.base.style, 'border-radius': radius, 'justify-content': 'center' } },
    children: template.children.flatMap(content) };
  if (!compact) return restart;
  const mark: RNode = { kind: 'icon', symbol: 'restart', when: [], states: [], group: false, order: 0, base: { style: { width: '18px', height: '18px' } } };
  return { ...restart, children: [mark], base: { ...restart.base, style: { ...restart.base.style,
    ...actionCircleRows(phone.button), ...(parseFloat(String(radius)) < 22 && { 'border-radius': radius }), display: 'flex', 'align-items': 'center', 'justify-content': 'center' } } };
}
