import { guideChannelFailureLabel } from '../channel-failure';
import { guideChannelStarLabel } from '../channel-star';
import { viewportGuideDay } from '../viewport-day';
import { restingGuideName } from '../name-motion';
import { WebGuideNameMotion } from './name-motion';
import { msg, type RecordingMark } from '@vela/core';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { NativeGuideProps, NativeGuideSurface } from '../native-grid';
import { cellId, gapId, programmeBox, railId } from '../geometry';
import { firstEndingAfter, GuideEngine, type Direction } from './engine';
import { GuidePainter } from './paint';

/** `minute` counts from `startsAt`, which moves when earlier days arrive while OK is held. */
type Target = { startsAt?: number; id: string; label: string; channel: string; index: number; minute: number; programme?: string; selected?: boolean; replay?: string;
  recording?: RecordingMark; left: number; top: number; width: number; height: number; rail?: boolean };
type Nodes = { root: HTMLDivElement; canvas: HTMLCanvasElement; scroll: HTMLDivElement; spacer: HTMLDivElement;
  buttons: HTMLDivElement; textSize: HTMLSpanElement; top: HTMLButtonElement };
import { GUIDE_HOLD_MS, guideBackAction, guideSelectAction, isOptionsKey, opensTvGuideGroups, spendPress } from '../tv-guide-keys';
import { isTvFormFactor } from '../../../tv-focus';

const directions = new Set<string>(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown']);
const REST_WINDOW = 120;
const WINDOW_INTERVAL = 100;
const AHEAD_ROWS = 24;
const layer: CSSProperties = { position: 'absolute', inset: 0 };
const buttonStyle = 'position:absolute;background:transparent;color:transparent;outline:none;border:0;margin:0;padding:0;cursor:pointer;box-sizing:border-box;';

function createSurface(nodes: Nodes, engine: GuideEngine, read: () => NativeGuideProps) {
  const { root, canvas, scroll, spacer, buttons, textSize, top } = nodes;
  const view = root.ownerDocument.defaultView!;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return;
  let disposed = false, dirty = true, focusRequest = false, restoringFocus = false;
  let frame = 0, frameAt = 0, ratio = 1, scrollAt = -Infinity, windowAt = -Infinity;
  let windowKey = '', selectionKey = '', left = 0, scrollTop = 0;
  let selectionPending = false, firstKeyFrame = false;
  let openingSelection = true;
  let held: string | undefined;
  let focusRail = false;
  let tabStop: HTMLButtonElement | undefined;
  let movingButton: HTMLButtonElement | undefined;
  let motion = false;
  let nativeScroll = false;
  let wheelAt = -Infinity, wheelSteps = false;
  let data: NativeGuideProps['data'] | undefined;
  let drag: { id: number; x: number; y: number; scrollX: number; scrollY: number; active: boolean } | undefined;
  let suppressClick = false;
  const pool = new Map<string, HTMLButtonElement>();
  const metadata = new WeakMap<HTMLButtonElement, Target>();
  const schedule = () => { if (!disposed && !frame) frame = view.requestAnimationFrame(draw); };
  const invalidate = () => { dirty = true; schedule(); };
  const painter = new GuidePainter(canvas, context, invalidate);
  const names = new WebGuideNameMotion(root);
  const reduceMotion = view.matchMedia('(prefers-reduced-motion: reduce)');
  let mouseX = -1, mouseY = -1, hoveredChannel: string | undefined;
  let chosenName = -1;
  const readName = () => painter.nameSlot(engine, chosenName);
  const motionPreferenceChanged = () => { if (reduceMotion.matches) names.stop(); else schedule(); };
  const metrics = { frames: 0, changedOffsets: 0, lastInput: 0, inputToDraw: 0, lastKey: '',
    samples: [] as { at: number; changed: boolean; pendingRows: number; blankRows: number; paintMs: number }[] };
  let paintedX = NaN, paintedY = NaN;
  let rtl = false;
  let contentWidth = 0;
  const scrollDirection = () => rtl ? -1 : 1;

  function layout() {
    const width = root.clientWidth, height = root.clientHeight;
    if (width <= 0 || height <= 0) return;
    names.stop();
    ratio = Math.max(1, (view.devicePixelRatio || 1) * root.getBoundingClientRect().width / width);
    rtl = view.getComputedStyle(root).direction === 'rtl';
    scroll.dir = rtl ? 'rtl' : 'ltr';
    const textScale = Math.max(0.5, textSize.offsetHeight / 16);
    engine.resize(width, height, textScale);
    painter.setLayout(rtl, textScale);
    scroll.style.top = `${engine.ruler}px`;
    // The rail and programmes share a scroll ancestor for native panning
    // and for row-major reading order. Rail buttons are pinned when at rest.
    contentWidth = Math.max(width, engine.rail + Math.ceil((engine.data?.minutes ?? 0) * engine.scale));
    spacer.style.width = `${contentWidth}px`;
    spacer.style.height = `${engine.channels.length * engine.rowHeight}px`;
    painter.invalidateRows();
    if (!motion) moveScroller();
    invalidate();
  }

  function moveScroller() {
    // Read back the clamped native offsets, but retain the engine's subpixel
    // position for the canvas. Some browsers expose integer scroll offsets.
    const target = engine.x * scrollDirection();
    if (Math.abs(scroll.scrollLeft - target) >= 0.75) scroll.scrollLeft = target;
    if (Math.abs(scroll.scrollTop - engine.y) >= 0.75) scroll.scrollTop = engine.y;
    left = scroll.scrollLeft * scrollDirection();
    scrollTop = scroll.scrollTop;
  }

  // Safari can report the viewer's last scroll only once the page they opened covers the guide, or not
  // at all when the guide is hidden first. The offsets themselves are already right.
  function keepScroll() {
    const nextLeft = scroll.scrollLeft * scrollDirection(), nextTop = scroll.scrollTop;
    if (!nativeScroll || root.clientHeight === 0 || nextLeft === left && nextTop === scrollTop) return;
    left = nextLeft;
    scrollTop = nextTop;
    engine.scroll(left, scrollTop);
  }

  function scrollChanged() {
    if (!read().active) { keepScroll(); return; }
    const nextLeft = scroll.scrollLeft * scrollDirection(), nextTop = scroll.scrollTop;
    if (root.clientHeight === 0 || nextLeft === left && nextTop === scrollTop) return;
    if (!nativeScroll) {
      // A focus or layout update can nudge the browser's scroll offset. A
      // keyboard step, including one waiting for listings, owns it until
      // a pointer, wheel, or touch scroll takes over.
      if (!motion) moveScroller();
      return;
    }
    left = nextLeft;
    names.stop();
    scrollTop = nextTop;
    engine.scroll(left, scrollTop);
    scrollAt = view.performance.now();
    setMotion(true);
    invalidate();
  }

  function setMotion(next: boolean) {
    if (motion === next) return;
    motion = next;
    if (next) painter.hover(undefined);
    buttons.style.pointerEvents = next ? 'none' : '';
    const active = activeButton();
    for (const node of pool.values()) setParked(node, next && node !== active);
  }

  function setParked(node: HTMLButtonElement, parked: boolean) {
    const tabIndex = !parked && node === tabStop ? 0 : -1;
    if (node.tabIndex !== tabIndex) node.tabIndex = tabIndex;
    if (parked && !node.hasAttribute('aria-hidden')) node.setAttribute('aria-hidden', 'true');
    if (!parked && node.hasAttribute('aria-hidden')) node.removeAttribute('aria-hidden');
  }

  function setTabStop(node: HTMLButtonElement | undefined) {
    const previous = tabStop;
    tabStop = node;
    if (previous && previous !== node) previous.tabIndex = -1;
    if (node) setParked(node, false);
  }

  function activeButton() {
    const element = root.ownerDocument.activeElement as HTMLButtonElement | null;
    return element && metadata.has(element) ? element : undefined;
  }

  function programme(index: number, minute: number, selected = false, cell = engine.cell(index, minute)): Target | undefined {
    const channel = engine.channels[index];
    if (!channel) return;
    const row = engine.rows.get(channel.id);
    const box = programmeBox(engine.rowHeight);
    const rowTop = index * engine.rowHeight + box.top;
    const top = Math.max(rowTop, engine.y);
    const height = Math.max(1, Math.min(rowTop + box.height, engine.y + engine.body) - top);
    const bounds = (start: number, end: number) => {
      const left = Math.max(engine.x + 6, Math.min(engine.x + engine.timeline - 7, start * engine.scale + 2));
      const right = Math.min(engine.x + engine.timeline - 6, end * engine.scale - 2);
      return { left: left + engine.rail, width: Math.max(1, right - left) };
    };
    if (cell) {
      const start = cell.from - engine.origin, end = cell.to - engine.origin;
      return { id: cellId(cell.id, channel.id), label: cell.label, channel: channel.id, index, minute: selected ? minute : Math.max(0, start),
        programme: cell.id, selected, replay: cell.replay && cell.title ? cell.id : undefined,
        recording: cell.title ? cell.recording : undefined,
        ...bounds(start, end), top, height };
    }
    if (engine.pending(index, minute) && !engine.unavailable(index, minute)) return;
    const watch = msg('ui.watchChannel', { channel: channel.name });
    if (!row?.listed || engine.unavailable(index, minute)) return channelTarget(index, minute);
    const gap = engine.gap(index, minute);
    if (gap) return { id: gapId(channel.id, gap.from), label: `${engine.data?.emptyLabel}. ${watch}`, channel: channel.id, index, minute,
      ...bounds(gap.from, gap.to), top, height };
  }

  /** What is on now, also while the clock the page was given is a little behind the focus. */
  function airsNow(target: Target) {
    const cell = target.programme ? engine.cell(target.index, target.minute) : undefined, now = read().data.now + engine.origin;
    return !!cell && cell.from <= now && now < cell.to;
  }

  /** The whole visible row, for a channel with no programme to name. */
  function channelTarget(index: number, minute: number): Target | undefined {
    const channel = engine.channels[index];
    if (!channel) return;
    const box = programmeBox(engine.rowHeight);
    const rowTop = index * engine.rowHeight + box.top;
    const top = Math.max(rowTop, engine.y);
    return { id: `guide-empty-${channel.id}`, label: guideChannelFailureLabel(msg('ui.watchChannel', { channel: channel.name }), engine.channelFailure(channel)), channel: channel.id, index, minute,
      left: engine.x + engine.rail + 6, top, width: Math.max(1, engine.timeline - 12),
      height: Math.max(1, Math.min(rowTop + box.height, engine.y + engine.body) - top) };
  }

  function marker(node: HTMLButtonElement, mark: 'replay' | 'recording', testId: string | undefined, left: number) {
    const previous = node.querySelector<HTMLElement>(`[data-guide-mark="${mark}"]`);
    if (!testId) { previous?.remove(); return; }
    const element = previous ?? root.ownerDocument.createElement('span');
    element.dataset.guideMark = mark;
    element.dataset.testid = testId;
    element.style.cssText = `position:absolute;inset-inline-start:${left}px;top:12px;width:12px;height:12px;pointer-events:none;`;
    element.setAttribute('aria-hidden', 'true');
    if (!previous) node.append(element);
  }

  function place(node: HTMLButtonElement, target: Target) {
    const before = metadata.get(node);
    target.startsAt = engine.data?.startsAt;
    metadata.set(node, target);
    if (before?.id !== target.id) { node.id = target.id; node.dataset.testid = target.id; }
    if (before?.label !== target.label) node.setAttribute('aria-label', target.label);
    if (before?.selected !== target.selected) {
      if (target.selected) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');
    }
    if (before?.replay !== target.replay) marker(node, 'replay', target.replay ? `replay-${target.replay}` : undefined, 12);
    if (before?.recording !== target.recording || before?.replay !== target.replay)
      marker(node, 'recording', target.recording ? `record-dot-${target.recording}` : undefined, target.replay ? 29 : 12);
    const { left, top, width, height } = target;
    node.style.left = `${rtl ? contentWidth - left - width : left}px`; node.style.top = `${top}px`;
    node.style.width = `${width}px`; node.style.height = `${height}px`;
  }

  function realButton(target: Target) {
    let node = pool.get(target.id);
    if (!node) {
      node = root.ownerDocument.createElement('button');
      node.type = 'button';
      node.tabIndex = -1;
      node.style.cssText = buttonStyle;
      pool.set(target.id, node);
      buttons.append(node);
    }
    place(node, target);
    return node;
  }

  function railTarget(index: number): Target | undefined {
    const channel = engine.channels[index];
    if (!channel) return;
    return { id: railId(channel.id), label: guideChannelFailureLabel(guideChannelStarLabel(msg('ui.watchChannel', { channel: channel.name }),
      engine.favourite(channel)), engine.channelFailure(channel)),
      channel: channel.id, index, minute: engine.minute, rail: true,
      left: scroll.scrollLeft * scrollDirection(), top: index * engine.rowHeight, width: engine.rail, height: engine.rowHeight };
  }

  function focusButton(target: HTMLButtonElement, active = activeButton()) {
    setTabStop(target);
    if (target === active) return;
    restoringFocus = true;
    target.focus({ preventScroll: true });
    restoringFocus = false;
    if (active && motion) setParked(active, true);
  }

  function selectedTarget() {
    return focusRail ? railTarget(engine.index) : programme(engine.index, engine.minute, true);
  }

  function syncMovingFocus() {
    const active = activeButton();
    if (nativeScroll || !active) return;
    const selected = selectedTarget();
    if (!selected) return;
    const existing = pool.get(selected.id);
    if (existing === active) return;
    const node = realButton(selected);
    focusButton(node, active);
    if (movingButton && movingButton !== node) {
      pool.delete(metadata.get(movingButton)!.id);
      movingButton.remove();
    }
    // Keep the last resting window and at most one extra button during a glide.
    if (movingButton !== node) movingButton = existing ? undefined : node;
  }

  function syncButtons() {
    movingButton = undefined;
    const window = engine.window();
    const ordered: Target[] = [];
    const active = activeButton();
    // Focus rests on the row itself while its listings load. The channel name is another choice.
    const selected = programme(engine.index, engine.minute, true)
      ?? (active && !focusRail && !nativeScroll ? channelTarget(engine.index, engine.minute) : undefined);
    for (let i = window.first; i < window.last; i++) {
      const channel = engine.channels[i]!;
      const targets: Target[] = [];
      const row = engine.rows.get(channel.id);
      const from = window.from + engine.origin, to = window.to + engine.origin;
      if (row) for (let c = firstEndingAfter(row.ends, from); c < row.cells.length; c++) {
        const cell = row.cells[c]!;
        if (cell.from >= to) break;
        const target = programme(i, Math.max(from, cell.from) - engine.origin, false, cell);
        if (target) targets.push(target.id === selected?.id ? selected : target);
      }
      if (!targets.length) {
        const target = programme(i, Math.max(window.from, Math.min(window.to - 0.01, engine.minute)));
        if (target) targets.push(target.id === selected?.id ? selected : target);
      }
      if (selected?.index === i && engine.minute >= engine.x / engine.scale &&
          engine.minute < (engine.x + engine.timeline) / engine.scale && !targets.some(target => target.id === selected.id)) {
        targets.push(selected);
        targets.sort((a, b) => a.left - b.left);
      }
      const rail = railTarget(i)!;
      ordered.push(rail, ...targets);
    }

    const keep = new Set(ordered.map(target => target.id));
    const selectedId = focusRail ? engine.channel && railId(engine.channel.id) : selected?.id;
    const entry = ordered.find(target => target.id === selectedId)
      ?? ordered.find(target => !!target.rail === focusRail) ?? ordered[0];
    for (const target of ordered) realButton(target);
    const destination = entry && pool.get(entry.id);
    if (destination && (focusRequest || active && (!nativeScroll || !keep.has(metadata.get(active)!.id)))) {
      focusButton(destination, active);
      focusRequest = false;
    } else setTabStop(active && keep.has(metadata.get(active)!.id) ? active : destination);

    for (const [id, node] of pool) if (!keep.has(id)) {
      pool.delete(id);
      node.remove();
    }
    // Move siblings around the focused node so DOM reordering never blurs it.
    const focused = activeButton();
    const orderedNodes = ordered.map(target => pool.get(target.id)!);
    const pivot = focused ? orderedNodes.indexOf(focused) : -1;
    let next = focused && pivot >= 0 ? focused : null;
    for (let i = (pivot >= 0 ? pivot : orderedNodes.length) - 1; i >= 0; i--) {
      const node = orderedNodes[i]!;
      if (node.nextSibling !== next) buttons.insertBefore(node, next);
      next = node;
    }
    if (focused && pivot >= 0) {
      let before = focused;
      for (let i = pivot + 1; i < orderedNodes.length; i++) {
        const node = orderedNodes[i]!;
        if (before.nextSibling !== node) buttons.insertBefore(node, before.nextSibling);
        before = node;
      }
    }
    for (const node of orderedNodes) setParked(node, motion && node !== activeButton());
    top.hidden = read().topInToolbar === true || engine.y < engine.body;
  }

  function sendSelection(press = false, target?: Target, options = false) {
    const props = read();
    const focus = target ?? selectedTarget();
    const channel = focus?.channel ?? engine.channel?.id;
    if (!channel) return;
    const minute = focus?.minute ?? engine.minute;
    const focused = Boolean(activeButton());
    const key = `${channel}:${focus?.programme ?? ''}:${Math.floor(minute)}:${openingSelection}:${focused}`;
    if (!press && !options && key === selectionKey) return;
    selectionKey = key;
    // The hit target and its airing time belong to the same painted listings.
    // A newer controller read can arrive between drawing the button and Select.
    const watch = press && focus && !focus.programme;
    props.onProgramme({ nativeEvent: { channel, minute, id: focus?.programme,
      press, focused, startsAt: focus?.startsAt ?? engine.data?.startsAt, opening: openingSelection && !press,
      action: options ? 'options' : watch ? 'watch' : !press ? 'details' : undefined } });
  }

  function publishWindow(now: number, resting: boolean) {
    if (!engine.data || !engine.channel || engine.body < 1) return;
    const next = engine.window();
    const first = Math.floor(next.first / 4) * 4;
    // Keep a few seconds of scrolling in the local row cache. The controller
    // uses this window to request listings before they are needed on screen.
    const last = Math.min(engine.channels.length, Math.ceil(next.last / 4) * 4 + AHEAD_ROWS);
    const from = Math.floor(next.from / 30) * 30;
    const to = Math.ceil(next.to / 30) * 30;
    const requested = next.requestedMinute == null ? undefined : Math.round(next.requestedMinute / 30) * 30;
    const day = viewportGuideDay(engine.data.days, engine.data.startsAt, engine.x / engine.scale, engine.data.now)?.offset;
    const moving = Boolean(held) || !resting;
    const key = `${first}:${last}:${from}:${to}:${requested ?? ''}:${day ?? ''}:${moving}`;
    if (key === windowKey || !resting && now - windowAt < WINDOW_INTERVAL) return;
    windowAt = now;
    windowKey = key;
    read().onWindow({ nativeEvent: { first, last, from, to, channel: engine.channels[first]?.id, requestedMinute: requested, day, moving } });
  }

  function draw(now: number) {
    frame = 0;
    if (!read().active) return;
    const x = engine.x, y = engine.y, index = engine.index, minute = engine.minute;
    engine.advance(now, frameAt ? Math.min(now - frameAt, 50) : 16);
    frameAt = now;
    const moving = engine.moving || now - scrollAt < REST_WINDOW;
    const wasMoving = motion;
    if (moving) names.stop();
    const firstPicture = firstKeyFrame && !focusRequest;
    firstKeyFrame = false;
    // Park the native scroll layer during canvas-driven motion. Moving it
    // alongside the canvas makes the browser composite two scrolling layers.
    if ((!moving && !firstPicture) || focusRequest) moveScroller();
    const changed = x !== engine.x || y !== engine.y;
    painter.focusRail(focusRail);
    painter.showFocus(!read().panelOpen);
    const repaint = dirty || changed || index !== engine.index || minute !== engine.minute;
    if (repaint) {
      const diagnostics = read().diagnostics;
      const began = diagnostics ? view.performance.now() : 0;
      const painted = painter.paint(engine, ratio, firstPicture);
      if (painted && diagnostics) {
        const moved = engine.x !== paintedX || engine.y !== paintedY;
        paintedX = engine.x; paintedY = engine.y;
        const at = view.performance.now(), visible = engine.window();
        let pendingRows = 0, blankRows = 0;
        for (let i = visible.first; i < visible.last; i++) {
          if (!engine.pending(i, (visible.from + visible.to) / 2)) continue;
          pendingRows++;
          const row = engine.rows.get(engine.channels[i]!.id);
          const cell = row?.cells[firstEndingAfter(row.ends, visible.from + engine.origin)];
          if (!cell || cell.from >= visible.to + engine.origin) blankRows++;
        }
        metrics.frames++;
        if (moved) metrics.changedOffsets++;
        if (metrics.lastInput) { metrics.inputToDraw = at - metrics.lastInput; metrics.lastInput = 0; }
        if (metrics.samples.length >= 1800) metrics.samples.splice(0, 600);
        metrics.samples.push({ at, changed: moved, pendingRows, blankRows, paintMs: at - began });
      }
    }
    if (firstPicture) {
      // Submit the first changed picture before moving the hit targets or
      // running the selection callback. A release can arrive before this draw.
      schedule();
      return;
    }
    setMotion(moving);
    if (((repaint || wasMoving) && !moving) || focusRequest) syncButtons();
    else if (moving && repaint) syncMovingFocus();
    if (!moving) {
      if (wasMoving) {
        const hit = mouseX >= 0 ? root.ownerDocument.elementFromPoint(mouseX, mouseY) : null;
        hoveredChannel = hit ? metadata.get(hit as HTMLButtonElement)?.channel : undefined;
      }
      const candidate = restingGuideName(hoveredChannel, activeButton() ? engine.channel?.id : undefined,
        Boolean(data?.nameMotion) && !reduceMotion.matches, !!held, !!drag?.active);
      chosenName = candidate === undefined ? -1 : engine.indexOf(candidate) ?? -1;
      names.rest(chosenName < 0 ? undefined : candidate, readName);
    }
    if (!moving && selectionPending && !engine.waitingForStep && !engine.waitingForOpening) {
      // Until its listings arrive there is only a channel to name. The next resting
      // draw with a programme under the focus has to correct those details.
      selectionPending = !selectedTarget();
      sendSelection();
    }
    publishWindow(now, !moving);
    dirty = false;
    if (moving) schedule();
  }

  function focusIn(event: FocusEvent) {
    if (restoringFocus) return;
    const target = metadata.get(event.target as HTMLButtonElement);
    if (!target) return;
    const index = engine.indexOf(target.channel);
    if (index === undefined) return;
    openingSelection = false;
    focusRail = !!target.rail;
    setTabStop(event.target as HTMLButtonElement);
    engine.select(index, focusRail ? engine.minute : target.minute);
    selectionPending = true;
    invalidate();
  }

  function focusOut(event: FocusEvent) {
    if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return;
    names.stop();
    engine.stop();
    held = undefined;
    clearTimeout(pendingLeft);
    pendingLeft = undefined;
    dropHolds();
    invalidate();
  }

  function keyDown(event: KeyboardEvent) {
    const target = metadata.get(event.target as HTMLButtonElement);
    if (!read().active || read().panelOpen || event.altKey || event.metaKey || event.ctrlKey) return;
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      engine.stop();
      held = undefined;
      if (read().holdBack) {
        if (!event.repeat) {
          dropHolds();
          backStart = event.timeStamp;
          holding = setTimeout(() => {
            dropHolds();
            if (!read().active) return;
            spendPress(view, 'Escape');
            read().onExit({ nativeEvent: { toolbar: false, escape: false, heldBack: true } });
          }, GUIDE_HOLD_MS);
        }
        return;
      }
      read().onExit({ nativeEvent: { toolbar: false, escape: true } });
      return;
    }
    if (!target) return;
    if (key === 'ArrowLeft' && isTvFormFactor() && (pendingLeft !== undefined ||
        !event.repeat && opensTvGuideGroups(target.minute, read().data.now, airsNow(target)))) {
      event.preventDefault();
      event.stopPropagation();
      if (pendingLeft === undefined) pendingLeft = setTimeout(() => {
        pendingLeft = undefined;
        if (!read().active) return;
        held = key;
        names.stop();
        nativeScroll = false;
        engine.keyDown('ArrowLeft', view.performance.now());
        selectionPending = true;
        invalidate();
      }, GUIDE_HOLD_MS);
      return;
    }
    if (isTvFormFactor() && isOptionsKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && target.programme) sendSelection(false, target, true);
      return;
    }
    if (isTvFormFactor() && key === 'Enter' && target.programme) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        dropHolds();
        selectStart = { at: event.timeStamp, target };
        holding = setTimeout(() => {
          dropHolds();
          if (!read().active) return;
          spendPress(view, 'Enter');
          sendSelection(false, target, true);
        }, GUIDE_HOLD_MS);
      }
      return;
    }
    if (key === 'Enter') {
      // Activate the programme on this keydown. The next listings frame can
      // move a transparent button before the browser dispatches its click.
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) activate(target);
      return;
    }
    if (key === 'ArrowUp' && engine.index === 0) {
      event.preventDefault();
      engine.stop();
      held = undefined;
      read().onExit({ nativeEvent: { toolbar: true } });
      return;
    }
    const startKey = rtl ? 'ArrowRight' : 'ArrowLeft', endKey = rtl ? 'ArrowLeft' : 'ArrowRight';
    const toRail = !target.rail && (key === 'Home' || key === startKey && engine.minute <= 0);
    const toProgramme = target.rail && key === endKey;
    if (toRail || toProgramme) {
      const index = engine.indexOf(target.channel);
      if (index === undefined) return;
      engine.stop();
      held = undefined;
      nativeScroll = false;
      engine.select(index, engine.minute);
      focusRail = toRail;
      openingSelection = false;
      focusRequest = true;
      selectionPending = true;
      invalidate();
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!directions.has(key) || target.rail && key === startKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (held === key) return;
    names.stop();
    held = key;
    nativeScroll = false;
    const now = view.performance.now();
    if (read().diagnostics) { metrics.lastInput = now; metrics.lastKey = key; }
    firstKeyFrame = !motion;
    openingSelection = false;
    const direction = key === startKey ? 'ArrowLeft' : key === endKey ? 'ArrowRight' : key;
    engine.keyDown(direction as Direction, now);
    selectionPending = true;
    invalidate();
  }

  let selectStart: { at: number; target: Target } | undefined;
  let backStart: number | undefined;
  let holding: ReturnType<typeof setTimeout> | undefined;
  function dropHolds() {
    clearTimeout(holding);
    holding = selectStart = backStart = undefined;
  }
  let pendingLeft: ReturnType<typeof setTimeout> | undefined;
  function keyUp(event: KeyboardEvent) {
    if (event.key === 'Enter' && selectStart) {
      const { at, target } = selectStart;
      dropHolds();
      const options = guideSelectAction(event.timeStamp - at) === 'options';
      if (read().active) sendSelection(!options, target, options);
      return;
    }
    if (event.key === 'Escape' && backStart !== undefined) {
      const heldBack = guideBackAction(event.timeStamp - backStart, true, true) === 'watchPreview';
      dropHolds();
      if (read().active) read().onExit({ nativeEvent: { toolbar: false, escape: !heldBack, heldBack } });
      return;
    }
    if (event.key === 'ArrowLeft' && pendingLeft !== undefined) {
      clearTimeout(pendingLeft);
      pendingLeft = undefined;
      if (read().active) read().onExit({ nativeEvent: { toolbar: false, groups: true } });
      return;
    }
    if (held !== event.key) return;
    held = undefined;
    engine.keyUp();
    invalidate();
  }

  function click(event: MouseEvent) {
    if (suppressClick) { event.preventDefault(); return; }
    const target = metadata.get(event.target as HTMLButtonElement);
    if (target) activate(target);
  }

  function activate(target: Target) {
    sendSelection(true, target);
  }

  function pointerHover(event: PointerEvent) {
    if (event.pointerType !== 'mouse') return;
    const inside = event.type === 'pointerover' || event.relatedTarget instanceof Node && root.contains(event.relatedTarget);
    mouseX = inside ? event.clientX : -1;
    mouseY = inside ? event.clientY : -1;
    if (motion) return;
    const element = event.type === 'pointerover' ? event.target : event.relatedTarget;
    const target = element instanceof HTMLElement ? metadata.get(element as HTMLButtonElement) : undefined;
    if (hoveredChannel !== target?.channel) {
      hoveredChannel = target?.channel;
      names.stop();
      schedule();
    }
    painter.hover(target);
  }

  function wheel(event: WheelEvent) {
    if (event.ctrlKey || event.metaKey) return;
    names.stop();
    const now = view.performance.now();
    if (now - wheelAt > REST_WINDOW || held) {
      engine.stop();
      wheelSteps = !read().data.web?.still && (event.deltaMode !== 0 ||
        event.deltaX === 0 && Number.isInteger(event.deltaY) && Math.abs(event.deltaY) >= 80);
    }
    wheelAt = now;
    held = undefined;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? engine.body : 1;
    if (wheelSteps) {
      event.preventDefault();
      nativeScroll = false;
      engine.wheel(event.deltaX * unit * scrollDirection(), event.deltaY * unit);
      setMotion(true);
      invalidate();
      return;
    }
    if (!nativeScroll) moveScroller();
    nativeScroll = true;
    engine.stop();
    if (scroll.contains(event.target as Node)) return; // Native wheel / trackpad scrolling.
    event.preventDefault();
    scroll.scrollBy(event.deltaX * unit, event.deltaY * unit);
  }

  function pointerDown(event: PointerEvent) {
    held = undefined;
    if (!nativeScroll) moveScroller();
    nativeScroll = true;
    wheelAt = -Infinity;
    engine.stop();
    suppressClick = false;
    if (event.button !== 0 || event.pointerType !== 'mouse') return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, scrollX: scroll.scrollLeft, scrollY: scroll.scrollTop, active: false };
  }

  function pointerMove(event: PointerEvent) {
    if (event.pointerType === 'mouse') { mouseX = event.clientX; mouseY = event.clientY; }
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.active && Math.hypot(dx, dy) <= 5) return;
    if (!drag.active) {
      drag.active = true;
      root.setPointerCapture(event.pointerId);
    }
    suppressClick = true;
    const scale = ratio / (view.devicePixelRatio || 1);
    nativeScroll = true;
    scroll.scrollLeft = drag.scrollX - dx / scale;
    scroll.scrollTop = drag.scrollY - dy / scale;
    // The scroll event comes later. A layout before it would put the guide
    // back where the drag began.
    scrollChanged();
  }

  function pointerUp() {
    drag = undefined;
    schedule();
    // A click generated by pointerup is dispatched before the timer.
    if (suppressClick) view.setTimeout(() => { suppressClick = false; }, 0);
  }

  function topClick() {
    if (engine.channel) read().onProgramme({ nativeEvent: { channel: engine.channel.id, minute: engine.minute, press: false, action: 'top' } });
  }

  reduceMotion.addEventListener?.('change', motionPreferenceChanged);
  scroll.addEventListener('scroll', scrollChanged, { passive: true });
  root.addEventListener('keydown', keyDown);
  view.addEventListener('keyup', keyUp);
  root.addEventListener('focusin', focusIn);
  root.addEventListener('focusout', focusOut);
  root.addEventListener('click', click);
  root.addEventListener('wheel', wheel, { passive: false });
  root.addEventListener('pointerdown', pointerDown);
  root.addEventListener('pointerover', pointerHover);
  root.addEventListener('pointerout', pointerHover);
  root.addEventListener('pointermove', pointerMove);
  view.addEventListener('pointerup', pointerUp);
  view.addEventListener('pointercancel', pointerUp);
  top.addEventListener('click', topClick);
  view.addEventListener('resize', layout);
  const observer = new ResizeObserver(layout);
  observer.observe(root);
  observer.observe(textSize);
  const directionObserver = new MutationObserver(layout);
  for (let node: HTMLElement | null = root; node; node = node.parentElement)
    directionObserver.observe(node, { attributes: true, attributeFilter: ['dir'] });

  return {
    update(props: NativeGuideProps) {
      if (!props.active) keepScroll();
      const resizedLineup = props.channels.length !== engine.channels.length;
      if (engine.channels !== props.channels) names.stop();
      const oldChannel = engine.channel?.id;
      const oldY = engine.y;
      engine.setChannels(props.channels);
      if (oldY !== engine.y) nativeScroll = false;
      if (oldChannel && oldChannel !== engine.channel?.id) selectionPending = true;
      if (data !== props.data) {
        const old = data;
        data = props.data;
        engine.setData(data);
        if (!data.nameMotion || old?.web?.look !== data.web?.look) names.stop();
        if (data.web) painter.prepare(data.web.look);
        if (resizedLineup || !old || old.scale !== data.scale || old.row !== data.row || old.rail !== data.rail || old.minutes !== data.minutes) layout();
      }
      else if (resizedLineup) layout();
      if (engine.setCommand(props.command)) {
        if (!props.command.retainPosition) { nativeScroll = false; names.stop(); }
        focusRequest = !props.panelOpen && (props.command.focus || !!(props.command.restoreSelection && activeButton()));
        if (focusRequest) selectionKey = '';
        // A retained opening command may arrive after the viewer has already
        // entered the rail. Keep the lane while a grid button holds focus.
        if (focusRequest && (!props.command.retainPosition || !activeButton())) focusRail = false;
        if (focusRequest || props.command.serial > 0 && !props.command.retainPosition) selectionPending = true;
      }
      if (props.diagnostics) {
        root.dataset.guideSurface = 'canvas';
        (view as Window & { __velaWebGuideFrames?: typeof metrics }).__velaWebGuideFrames = metrics;
      }
      if (!props.active) { names.stop(); engine.stop(); held = undefined; }
      invalidate();
    },
    dispose() {
      clearTimeout(pendingLeft);
      dropHolds();
      keepScroll();
      disposed = true;
      names.dispose();
      reduceMotion.removeEventListener?.('change', motionPreferenceChanged);
      engine.stop();
      if (frame) view.cancelAnimationFrame(frame);
      observer.disconnect();
      directionObserver.disconnect();
      view.removeEventListener('resize', layout);
      scroll.removeEventListener('scroll', scrollChanged);
      root.removeEventListener('keydown', keyDown);
      view.removeEventListener('keyup', keyUp);
      root.removeEventListener('focusin', focusIn);
      root.removeEventListener('focusout', focusOut);
      root.removeEventListener('click', click);
      root.removeEventListener('wheel', wheel);
      root.removeEventListener('pointerdown', pointerDown);
      root.removeEventListener('pointerover', pointerHover);
      root.removeEventListener('pointerout', pointerHover);
      root.removeEventListener('pointermove', pointerMove);
      view.removeEventListener('pointerup', pointerUp);
      view.removeEventListener('pointercancel', pointerUp);
      top.removeEventListener('click', topClick);
      for (const node of pool.values()) node.remove();
      painter.dispose();
    },
  };
}

function CanvasGuide(props: NativeGuideProps) {
  const root = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const scroll = useRef<HTMLDivElement>(null), spacer = useRef<HTMLDivElement>(null), buttons = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLButtonElement>(null), textSize = useRef<HTMLSpanElement>(null);
  const surface = useRef<ReturnType<typeof createSurface>>(undefined);
  // React disconnects effects while a retained section is covered. Keep its location and
  // last command with the mounted guide even when the canvas listeners are disconnected.
  const [engine] = useState(() => new GuideEngine());
  const latest = useRef(props);
  latest.current = props;
  const look = props.data.web?.look;
  useLayoutEffect(() => {
    if (!root.current || !canvas.current || !scroll.current || !spacer.current || !buttons.current || !textSize.current || !top.current) return;
    surface.current = createSurface({ root: root.current, canvas: canvas.current, scroll: scroll.current,
      spacer: spacer.current, buttons: buttons.current, textSize: textSize.current, top: top.current }, engine, () => latest.current);
    return () => surface.current?.dispose();
  }, [engine]);
  useLayoutEffect(() => { surface.current?.update(props); });
  return <div ref={root} data-vela-guide-surface=""
    style={{ position: 'relative', flex: 1, minHeight: 0, isolation: 'isolate', overflow: 'hidden',
      borderRadius: 8, background: look?.page }}>
    <div role="group" aria-keyshortcuts="Home"
      aria-label={msg('ui.programmeGuideUseArrowKeysToMoveAndEnterToWatch')} style={layer}>
      <div ref={scroll} className="vela-guide-canvas-scroll"
        style={{ ...layer, overflow: 'auto', overflowAnchor: 'none', scrollbarWidth: 'none',
          overscrollBehavior: 'contain', touchAction: 'pan-x pan-y' }}>
        <div ref={spacer} style={{ position: 'relative' }}>
          <div ref={buttons} style={layer} />
        </div>
      </div>
      <span ref={textSize} aria-hidden="true" style={{ position: 'absolute', visibility: 'hidden',
        top: 0, left: 0, pointerEvents: 'none', fontSize: '1rem', lineHeight: 1 }}>M</span>
      <canvas ref={canvas} aria-hidden="true"
        style={{ ...layer, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 1, transform: 'translateZ(0)' }} />
    </div>
    {props.data.web?.touch ? (['earlier', 'later'] as const).map(action => (
      <button key={action} type="button" className="vela-guide-time-action"
        onClick={() => props.onProgramme({ nativeEvent: { channel: '', minute: 0, press: false, action } })}>
        {msg(action === 'earlier' ? 'ui.earlierProgrammes' : 'ui.laterProgrammes')}
      </button>
    )) : null}
    <style>{'.vela-guide-time-action:not(:focus){position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden}.vela-guide-time-action:focus{position:relative;z-index:3}'}</style>
    {props.data.web?.touch ? <button type="button" aria-label={msg('live.jumpToNow')}
      onClick={() => props.onProgramme({ nativeEvent: { channel: '', minute: 0, press: false, action: 'now' } })}
      style={{ position: 'absolute', top: 0, insetInlineStart: props.data.rail, insetInlineEnd: 0,
        height: props.data.web.ruler, zIndex: 2, border: 0, background: 'transparent' }} /> : null}
    <button ref={top} type="button" hidden data-testid="guide-back-to-top" aria-label={msg('live.backToTop')}
      style={{ position: 'absolute', bottom: 16, insetInlineEnd: 16, zIndex: 3, borderRadius: look?.radiusControl ?? 20,
        padding: '9px 14px', fontSize: '0.875rem', cursor: 'pointer', color: look?.ink, background: look?.ui.popover,
        border: `1px solid ${look?.edge ?? 'transparent'}`, fontFamily: String(look?.font(600).fontFamily ?? '') }}>
      ↑ {msg('live.backToTop')}
    </button>
  </div>;
}

export const WebGuideSurface: NativeGuideSurface = Object.assign(CanvasGuide, { selfDrawn: true, web: true });
