import { guideFailureSignSize, guideRailSubtitle, type GuideChannelFailure } from '../channel-failure';
import { GUIDE_REMINDER_SIZE, GUIDE_REMINDER_WIDTH, guideReminderIcon } from '../reminder-marks';
import { guideChannelStar, guideChannelStarCanvasX, guideChannelStarEdge, guideChannelStarPath } from '../channel-star';
import { shortGuideClock } from '../channel-layout';
import { GUIDE_COMPACT_CELL_WIDTH, guideCellInset, guideCellTitleFits } from '../geometry';
import { guideRulerLabelOffset } from '../channel-layout';
import { guideNameLines } from '../name-motion';
import type { NameSlot } from './name-motion';
import { viewportGuideDay } from '../viewport-day';
import { msg } from '@vela/core';
import { SYMBOLS } from '../../../icons';
import { firstEndingAfter, type Cell, type Channel, type GuideEngine, type Row } from './engine';
import { monogram, nowPillOffset, programmeBox, rulerLabelVisible } from '../geometry';
import { landscapeGuideCopy, landscapeGuideDetailFits } from '../phone-layout';
import type { GuideLook } from '../look';

type Context = CanvasRenderingContext2D;
type Hover = { index: number; programme?: string; rail?: boolean };

function rect(ctx: Context, colour: string, x: number, y: number, width: number, height: number) {
  if (width <= 0 || height <= 0) return;
  ctx.fillStyle = colour;
  ctx.fillRect(x, y, width, height);
}

function round(ctx: Context, x: number, y: number, width: number, height: number, radius: number) {
  ctx.beginPath();
  const r = Math.min(radius, width / 2, height / 2);
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, width, height, r);
  else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + width, y, x + width, y + height, r);
    ctx.arcTo(x + width, y + height, x, y + height, r);
    ctx.arcTo(x, y + height, x, y, r);
    ctx.arcTo(x, y, x + width, y, r);
    ctx.closePath();
  }
}

function clip(ctx: Context, x: number, y: number, width: number, height: number) {
  ctx.beginPath();
  ctx.rect(x, y, Math.max(0, width), Math.max(0, height));
  ctx.clip();
}

export function guideFont(look: GuideLook, weight: number, size: number) {
  const font = look.font(weight);
  return `${font.fontWeight ?? weight} ${size}px ${font.fontFamily || 'sans-serif'}`;
}

function paintGuideChannelFailure(ctx: Context, status: GuideChannelFailure, left: number, top: number, width: number, height: number, rtl: boolean) {
  const { fill, ink, inset, sign } = status;
  const size = guideFailureSignSize(status, height);
  const start = left + (rtl ? width - inset - size : inset);
  const x = start + size / 2;
  const y = top + inset + size / 2;
  ctx.save();
  round(ctx, start + 0.5, top + inset + 0.5, size - 1, size - 1, size / 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.translate(x, y);
  const scale = size / 12;
  ctx.scale(rtl ? -scale : scale, scale);
  ctx.font = '800 9px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = ink;
  ctx.fillText(sign, 0, 0);
  ctx.restore();
}

const CACHE_ROWS = 24;

export class GuidePainter {
  private readonly textCache = new Map<string, string>();
  private readonly widths = new Map<string, number>();
  private readonly nameBlocks = new Map<string, ReturnType<typeof guideNameLines>>();
  private readonly images = new Map<string, HTMLImageElement>();
  private readonly decoded = new WeakSet<HTMLImageElement>();
  private readonly rows = new Map<string, { bitmap: HTMLCanvasElement; channel: Channel; row?: Row; logo?: HTMLImageElement; failure?: GuideChannelFailure }>();
  private readonly reminderGlyph = typeof Path2D === 'function' ? new Path2D(guideReminderIcon) : undefined;
  private readonly replayGlyph = typeof Path2D === 'function' ? new Path2D(SYMBOLS.replay!.paths[0]) : undefined;
  private look: GuideLook | undefined;
  private key = '';
  private rtl = false;
  private star?: Path2D;
  private railFocused = false;
  private textScale = 1;
  private fontsReady = false;
  private generation = 0;
  private hovered: Hover | undefined;
  private previous: { data: GuideEngine['data']; channels: GuideEngine['channels']; generation: number; hovered?: Hover;
    width: number; height: number; dpr: number; x: number; y: number; index: number } | undefined;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly ctx: Context,
    private readonly paintAgain: () => void) {}

  prepare(look: GuideLook) {
    if (this.look === look) return;
    this.look = look;
    this.rows.clear();
    this.textCache.clear();
    this.widths.clear();
    this.nameBlocks.clear();
    const fonts = [[400, 12], [500, 12], [600, 13], [620, 14], [650, 12], [680, 14], [700, 14]];
    const loads = fonts.map(([weight, size]) => this.canvas.ownerDocument.fonts?.load(guideFont(look, weight!, size!)));
    const generation = ++this.generation;
    this.fontsReady = loads.every(load => !load);
    if (!this.fontsReady) void Promise.allSettled(loads).then(() => {
      if (this.generation !== generation) return;
      this.fontsReady = true;
      this.paintAgain();
    });
  }

  setLayout(rtl: boolean, textScale: number) {
    if (rtl === this.rtl && textScale === this.textScale) return;
    this.rtl = rtl;
    this.textScale = textScale;
    this.previous = undefined;
    this.textCache.clear();
    this.widths.clear();
    this.nameBlocks.clear();
    this.invalidateRows();
  }

  private focusShown = true;

  showFocus(shown: boolean) {
    if (this.focusShown === shown) return;
    this.focusShown = shown;
    this.previous = undefined;
    this.invalidateRows();
  }

  focusRail(focused: boolean) {
    if (focused === this.railFocused) return;
    this.railFocused = focused;
    this.previous = undefined;
  }

  private font(weight: number, size: number) {
    return guideFont(this.look!, weight, size * this.textScale);
  }

  hover(target: Hover | undefined) {
    const before = this.hovered;
    if (before?.index === target?.index && before?.programme === target?.programme && before?.rail === target?.rail) return;
    this.hovered = target;
    this.paintAgain();
  }

  invalidateRows() { this.rows.clear(); }
  dispose() {
    this.generation++;
    this.rows.clear();
    this.images.clear();
  }

  private measure(ctx: Context, text: string) {
    const key = `${ctx.font}\n${text}`;
    const cached = this.widths.get(key);
    if (cached !== undefined) return cached;
    const width = ctx.measureText(text).width;
    if (this.widths.size >= 3500) this.widths.clear();
    this.widths.set(key, width);
    return width;
  }

  private text(ctx: Context, value: string, x: number, y: number, width: number, colour: string, size = 14, weight = 400, omitOverflow = false) {
    if (!value || width <= 4) return;
    const font = this.font(weight, size);
    if (ctx.font !== font) ctx.font = font;
    if (omitOverflow && this.measure(ctx, value) > width) return;
    const key = `${font}\n${Math.floor(width)}\n${value}`;
    let text = this.textCache.get(key);
    if (text === undefined) {
      text = value;
      if (this.measure(ctx, text) > width) {
        const chars = Array.from(text);
        let low = 0, high = chars.length;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          if (this.measure(ctx, chars.slice(0, mid).join('') + '…') <= width) low = mid;
          else high = mid - 1;
        }
        text = chars.slice(0, low).join('') + '…';
      }
      if (this.textCache.size > 3500) this.textCache.clear();
      this.textCache.set(key, text);
    }
    ctx.fillStyle = colour;
    ctx.textBaseline = 'middle';
    if (this.rtl) {
      // Mirror geometry around the viewport, then unmirror glyphs.
      ctx.save();
      ctx.translate(x, 0);
      ctx.scale(-1, 1);
      const firstLetter = /\p{L}/u.exec(value)?.[0] ?? '';
      ctx.direction = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(firstLetter) ? 'rtl' : 'ltr';
      ctx.textAlign = 'right';
      ctx.fillText(text, 0, y);
      ctx.restore();
    } else ctx.fillText(text, x, y);
  }

  private image(url: string) {
    if (!url) return;
    let image = this.images.get(url);
    if (!image) {
      if (this.images.size >= 160) this.images.delete(this.images.keys().next().value!);
      image = this.canvas.ownerDocument.createElement('img');
      this.images.set(url, image);
      const item = image;
      item.decoding = 'async';
      item.onload = () => {
        const ready = () => {
          this.decoded.add(item);
          // Only bitmaps that used this logo's placeholder need rebuilding.
          this.paintAgain();
        };
        if (typeof item.decode === 'function') void item.decode().then(ready, ready);
        else ready();
      };
      image.src = url;
    }
    if (this.decoded.has(image) && image.naturalWidth) return image;
  }

  private rail(ctx: Context, engine: GuideEngine, index: number, row: Row | undefined) {
    const look = this.look!;
    const channel = engine.channels[index]!;
    const { rail, rowHeight } = engine;
    const highlighted = index === engine.index || this.hovered?.index === index && this.hovered.rail;
    rect(ctx, highlighted ? look.railOn : look.rail, 0, 0, rail, rowHeight);
    rect(ctx, look.hairline, 0, rowHeight - 1, rail, 1);
    if (this.railFocused && index === engine.index) {
      ctx.strokeStyle = look.accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(2, 2, rail - 4, rowHeight - 4);
    }
    const small = engine.data?.web?.small;
    const identity = engine.data?.web?.identity;
    const slim = small && engine.data?.web?.touch;
    const logoWidth = identity?.logoWidth ?? (small ? 64 : 58), logoHeight = identity?.logoHeight ?? (slim ? Math.min(25, rowHeight * 0.42) : small ? 40 : 36);
    const logoX = identity?.inset ?? (small ? (rail - logoWidth) / 2 : 70);
    const slimName = slim ? this.nameBlock(ctx, channel.name, rail - 10, 11) : undefined;
    const line = 13 * this.textScale;
    const second = logoHeight + 2 + line * 2 <= rowHeight ? slimName?.second : undefined;
    const logoY = slim ? Math.max(0, (rowHeight - logoHeight - 2 - line * (second ? 2 : 1)) / 2) : (rowHeight - logoHeight) / 2;
    if (!small && !identity) {
      ctx.font = this.font(400, 12);
      this.text(ctx, channel.number, 58 - this.measure(ctx, channel.number), rowHeight / 2, 42, look.inkQuiet, 12);
    }
    round(ctx, logoX + 0.5, logoY + 0.5, logoWidth - 1, logoHeight - 1, 8);
    ctx.fillStyle = look.logoTile;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = look.hairline;
    ctx.stroke();
    const image = this.image(channel.logo);
    if (image) {
      const scale = Math.min((logoWidth - 12) / image.naturalWidth, (logoHeight - 12) / image.naturalHeight);
      const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
      const left = logoX + (logoWidth - width) / 2;
      const top = logoY + (logoHeight - height) / 2;
      if (this.rtl) {
        ctx.save();
        ctx.translate(left + width, top);
        ctx.scale(-1, 1);
        ctx.drawImage(image, 0, 0, width, height);
        ctx.restore();
      } else ctx.drawImage(image, left, top, width, height);
    } else {
      const letters = monogram(channel.name);
      ctx.font = this.font(750, 13);
      this.text(ctx, letters, logoX + (logoWidth - this.measure(ctx, letters)) / 2, logoY + logoHeight / 2, logoWidth - 8, look.inkSecondary, 13, 750);
    }
    if (engine.favourite(channel, row)) {
      const { inset, stroke } = guideChannelStar;
      const star = this.star ??= new Path2D(guideChannelStarPath);
      ctx.save();
      ctx.translate(guideChannelStarCanvasX(logoX, logoWidth, this.rtl), logoY + inset);
      if (this.rtl) ctx.scale(-1, 1);
      ctx.strokeStyle = guideChannelStarEdge;
      ctx.lineWidth = stroke;
      ctx.lineJoin = 'round';
      ctx.stroke(star);
      ctx.fillStyle = look.accent;
      ctx.fill(star);
      ctx.restore();
    }
    const failure = engine.channelFailure(channel);
    if (failure) paintGuideChannelFailure(ctx, failure, logoX, logoY, logoWidth, logoHeight, this.rtl);
    if (slimName) {
      const width = rail - 10;
      ctx.font = this.font(620, 11);
      const y = logoY + logoHeight + 2 + line / 2;
      const first = second ? slimName.first : channel.name;
      this.text(ctx, first, (rail - Math.min(width, this.measure(ctx, first))) / 2, y, width, look.ink, 11, 620);
      if (second) this.text(ctx, second, (rail - Math.min(width, this.measure(ctx, second))) / 2,
        y + line, width, look.ink, 11, 620);
      return;
    }
    if (small && !identity) {
      ctx.font = this.font(700, 12);
      this.text(ctx, channel.number, logoX + logoWidth - this.measure(ctx, channel.number) - 3,
        logoY + logoHeight - 8, logoWidth - 6, look.ink, 12, 700);
      return;
    }
    const nameX = identity ? identity.inset + logoWidth + identity.gap : 140;
    const room = rail - nameX - (identity?.inset ?? 14);
    const block = this.nameBlock(ctx, channel.name, room);
    const centre = rowHeight / 2 - 4 * this.textScale;
    const halfLine = block.second ? 8 * this.textScale : 0;
    this.text(ctx, block.first, nameX, centre - halfLine, room, look.ink, 14, 620);
    if (block.second) this.text(ctx, block.second, nameX, centre + halfLine, room, look.ink, 14, 620);
    if (!failure && row?.progress != null) {
      rect(ctx, look.track, nameX, rowHeight / 2 + 9 * this.textScale + halfLine, room, 2);
      rect(ctx, look.accent, nameX, rowHeight / 2 + 9 * this.textScale + halfLine, room * row.progress, 2);
    } else {
      const subtitle = guideRailSubtitle(failure, row?.progress, channel.group, engine.data?.emptyLabel,
        !failure && !!row && !row.listed && !engine.pending(index, engine.minute));
      const ink = (highlighted ? failure?.railOnInk : failure?.railInk) ?? look.inkQuiet;
      this.text(ctx, subtitle ?? '', nameX, rowHeight / 2 + 12 * this.textScale + halfLine, room, ink, 12);
    }
  }

  private nameBlock(ctx: Context, name: string, width: number, size = 14) {
    const key = `${width}\n${size}\n${name}`;
    let block = this.nameBlocks.get(key);
    if (!block) {
      ctx.font = this.font(620, size);
      block = guideNameLines(name, width, text => this.measure(ctx, text));
      if (this.nameBlocks.size >= 3500) this.nameBlocks.clear();
      this.nameBlocks.set(key, block);
    }
    return block;
  }

  nameSlot(engine: GuideEngine, index: number): NameSlot | undefined {
    const channel = engine.channels[index], look = this.look;
    const slim = engine.data?.web?.small && engine.data.web.touch;
    if (!channel || !look || !this.fontsReady || !slim && engine.data?.web?.small && !engine.data.web.identity) return;
    const top = engine.ruler + index * engine.rowHeight - engine.y;
    if (top < engine.ruler || top + engine.rowHeight > engine.height) return;
    const identity = engine.data?.web?.identity;
    const inset = slim ? 5 : identity ? identity.inset + identity.logoWidth + identity.gap : 140;
    const width = slim ? engine.rail - 10
      : engine.rail - inset - (identity?.inset ?? 14);
    const name = channel.name;
    const block = this.nameBlock(this.ctx, name, width, slim ? 11 : 14);
    if (!block.overflow) return;
    const slimLogoHeight = Math.min(25, engine.rowHeight * 0.42);
    const twoLines = block.second && (!slim || slimLogoHeight + 2 + 26 * this.textScale <= engine.rowHeight);
    const height = (slim ? (twoLines ? 26 : 13) : (twoLines ? 34 : 18)) * this.textScale;
    const centre = slim ? (engine.rowHeight + slimLogoHeight + 2) / 2 : engine.rowHeight / 2 - 4 * this.textScale;
    return {
      name, left: this.rtl ? engine.width - inset - width : inset,
      width, height, top: top + centre - height / 2, font: this.font(620, slim ? 11 : 14), colour: look.ink,
      background: index === engine.index || this.hovered?.index === index && this.hovered.rail ? look.railOn : look.rail,
      alignRight: this.rtl,
    };
  }

  private programme(ctx: Context, engine: GuideEngine, cell: Cell, selected: boolean, hovered: boolean) {
    const look = this.look!;
    const x = engine.rail + (cell.from - engine.origin) * engine.scale - engine.x + 2;
    const width = (cell.to - cell.from) * engine.scale - 4;
    const left = Math.max(engine.rail + 6, x);
    const right = Math.min(engine.width - 6, x + width);
    const shown = right - left;
    const { top, height } = programmeBox(engine.rowHeight);
    if (shown <= 1) return;
    round(ctx, left, top, shown, height, look.radiusCell);
    ctx.fillStyle = selected || hovered ? look.cellHover : cell.airing ? look.live : look.cell;
    ctx.fill();
    ctx.save();
    ctx.clip();
    if (cell.airing) {
      const fill = Math.min(shown, Math.max(0, cell.elapsed - (left - x)));
      rect(ctx, look.liveFill, left, top, fill, height);
      rect(ctx, look.accent, left, top + height - 2, fill, 2);
    }
    if (cell.tone) {
      ctx.globalAlpha = cell.ended ? 0.5 : 0.9;
      rect(ctx, cell.tone, left, 10, 3, engine.rowHeight - 21);
      ctx.globalAlpha = 1;
    }
    const inset = guideCellInset(shown);
    let textX = left + inset;
    const title = guideCellTitleFits(shown, 14 * this.textScale) ? cell.android?.title ?? cell.title : '';
    const badges = title && shown >= GUIDE_COMPACT_CELL_WIDTH;
    // A low row has no room for the usual spacing, so its lines stack around the middle of the cell.
    const low = height < 44 * this.textScale;
    const copy = engine.data?.web?.landscapeRows ? landscapeGuideCopy(height, this.textScale) : undefined;
    const detail = width > 110 * this.textScale &&
      (copy?.fits ?? (!low || landscapeGuideDetailFits(height - 4, 18 * this.textScale, 15 * this.textScale, 2)));
    const middle = low ? top + height / 2 : engine.rowHeight / 2;
    const labelY = copy ? detail ? top + copy.top + copy.title / 2 : top + height / 2
      : middle - (detail ? (low ? 8.5 : 9) * this.textScale : 0);
    const detailY = copy ? top + copy.top + copy.title + copy.gap + copy.detail / 2
      : middle + (low ? 10 : 11) * this.textScale;
    if (badges) {
      if ((cell.android?.replay ?? cell.replay) && right - textX - inset - 17 >= 2.25 * 14 * this.textScale) {
        if (this.replayGlyph) {
          ctx.save();
          ctx.translate(textX + (this.rtl ? 12 : 0), labelY - 6);
          ctx.scale(this.rtl ? -0.5 : 0.5, 0.5);
          ctx.lineWidth = 1.8;
          ctx.lineCap = ctx.lineJoin = 'round';
          ctx.strokeStyle = look.accent;
          ctx.stroke(this.replayGlyph);
          ctx.restore();
        } else this.text(ctx, '↺', textX, labelY, 13, look.accent, 12, 650);
        textX += 17;
      }
      const recording = cell.android?.recording ?? cell.recording;
      if (recording && right - textX - inset - 13 >= 2.25 * 14 * this.textScale) {
        ctx.beginPath();
        ctx.arc(textX + 4, labelY, 4, 0, Math.PI * 2);
        ctx.fillStyle = recording === 'conflict' ? look.inkQuiet : look.now;
        ctx.fill();
        textX += 13;
      }
      if (cell.reminder && !cell.ended && this.reminderGlyph) {
        ctx.save();
        ctx.translate(textX + (this.rtl ? GUIDE_REMINDER_SIZE : 0), labelY - GUIDE_REMINDER_SIZE / 2);
        ctx.scale(this.rtl ? -0.5 : 0.5, 0.5);
        ctx.lineWidth = 1.8;
        ctx.lineCap = ctx.lineJoin = 'round';
        ctx.strokeStyle = look.accent;
        ctx.stroke(this.reminderGlyph);
        ctx.restore();
        textX += GUIDE_REMINDER_WIDTH;
      }
    }
    const room = right - textX - inset;
    this.text(ctx, title, textX, labelY,
      room, look.programmeInk, 14, cell.airing ? 680 : 600);
    if (detail && title)
      this.text(ctx, cell.detail, textX, detailY, room,
        cell.airing ? look.programmeLiveInk : look.programmeSecondary, 12);
    ctx.restore();
    if (selected) {
      round(ctx, left + 1, top + 1, shown - 2, height - 2, look.radiusCell);
      ctx.strokeStyle = look.accent;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  private empty(ctx: Context, engine: GuideEngine, left: number, right: number, label: string, focused: boolean, gap = false) {
    const look = this.look!;
    if (right <= left + 4) return;
    const box = programmeBox(engine.rowHeight);
    round(ctx, left + 0.5, box.top + 0.5, right - left - 1, box.height - 1, look.radiusCell);
    if (gap) { ctx.fillStyle = look.cell; ctx.fill(); }
    ctx.lineWidth = 1;
    ctx.strokeStyle = focused ? look.accent : look.edge;
    ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    this.text(ctx, label, left + 16, engine.rowHeight / 2, right - left - 25, look.inkSecondary, 13);
  }

  private row(ctx: Context, engine: GuideEngine, index: number) {
    const data = engine.data!;
    const look = this.look!;
    const row = engine.rows.get(engine.channels[index]!.id);
    const from = engine.x / engine.scale, to = (engine.x + engine.timeline) / engine.scale;
    rect(ctx, look.hairline, engine.rail, engine.rowHeight - 1, engine.timeline, 1);
    this.rail(ctx, engine, index, row);
    const selected = index === engine.index ? engine.cell() : undefined;
    if (engine.pending(index, from, to)) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      rect(ctx, look.cell, engine.rail + 2, programmeBox(engine.rowHeight).top, engine.timeline - 4, programmeBox(engine.rowHeight).height);
      ctx.restore();
    }
    if (row) {
      for (let i = firstEndingAfter(row.ends, from + engine.origin); i < row.cells.length; i++) {
        const cell = row.cells[i]!;
        if (cell.from >= to + engine.origin) break;
        const hovered = this.hovered?.index === index && this.hovered.programme === cell.id;
        this.programme(ctx, engine, cell, this.focusShown && !this.railFocused && selected === cell, hovered);
      }
    }
    const unavailable = engine.unavailable(index, from);
    if (!selected && (unavailable || !row?.listed && !engine.pending(index, from))) {
      this.empty(ctx, engine, engine.rail + 6, engine.width - 6,
        unavailable ? msg('live.watch') : `${data.emptyLabel} · ${msg('live.watch')}`, this.focusShown && index === engine.index);
    } else if (!selected && index === engine.index) {
      const gap = engine.gap(index, engine.minute);
      if (gap) this.empty(ctx, engine,
        Math.max(engine.rail + 6, engine.rail + gap.from * engine.scale - engine.x + 2),
        Math.min(engine.width - 6, engine.rail + gap.to * engine.scale - engine.x - 2),
        data.emptyLabel, this.focusShown, true);
    }
  }

  paint(engine: GuideEngine, dpr: number, firstKeyPicture = false) {
    const { ctx, canvas, look } = this;
    if (!engine.data || !look || engine.width <= 0 || engine.height <= 0) return false;
    const { width, height, rail, ruler, x, y, rowHeight } = engine;
    const physicalWidth = Math.ceil(width * dpr), physicalHeight = Math.ceil(height * dpr);
    if (canvas.width !== physicalWidth || canvas.height !== physicalHeight) {
      canvas.width = physicalWidth;
      canvas.height = physicalHeight;
    }
    ctx.setTransform(this.rtl ? -dpr : dpr, 0, 0, dpr, this.rtl ? width * dpr : 0, 0);
    ctx.direction = 'ltr';
    const previous = this.previous;
    this.previous = undefined;
    const data = engine.data;
    const nowX = data.now * engine.scale - x;
    if (firstKeyPicture && this.fontsReady && !this.hovered && previous?.data === data && !previous.hovered
      && previous.channels === engine.channels && previous.generation === this.generation
      && previous.width === width && previous.height === height && previous.dpr === dpr
      && Math.min(previous.index, engine.index) * rowHeight >= y
      && ruler + (Math.max(previous.index, engine.index) + 1) * rowHeight - y <= height
      && previous.x === x && previous.y === y && Number.isInteger((ruler - y) * dpr) && Number.isInteger(rowHeight * dpr)) {
      // A tap within the viewport changes only the old and new focus rows.
      // Paint those rows before asking the compositor for a new picture.
      for (const index of new Set([previous.index, engine.index])) {
        const top = ruler + index * rowHeight - y;
        rect(ctx, look.page, 0, top, width, rowHeight);
        rect(ctx, look.panel, 0, top, width, rowHeight);
        for (const tick of data.ticks) {
          const at = rail + tick.minute * engine.scale - x;
          if (at >= rail && at < width) rect(ctx, tick.hour ? look.hour : look.half, at, top, 1, rowHeight);
        }
        ctx.save();
        ctx.translate(0, top);
        this.row(ctx, engine, index);
        ctx.restore();
        if (data.now >= 0 && nowX >= 0 && nowX < width - rail) rect(ctx, look.now, rail + nowX, top, 1, rowHeight);
        rect(ctx, look.edge, rail - 1, top, 1, rowHeight);
      }
      this.previous = { ...previous, index: engine.index };
      return true;
    }
    rect(ctx, look.page, 0, 0, width, height);
    rect(ctx, look.panel, 0, 0, width, height);
    if (!this.fontsReady) return false;
    const key = `${width}:${dpr}:${x}:${data.now}:${data.scale}:${engine.origin}:${rail}:${rowHeight}:${data.emptyLabel}`;
    const horizontal = this.key !== key;
    if (horizontal) { this.key = key; this.invalidateRows(); }
    const window = engine.window();
    for (let i = Math.max(0, window.first - 3); i < Math.min(engine.channels.length, window.last + 3); i++) {
      this.image(engine.channels[i]!.logo);
    }
    ctx.save();
    clip(ctx, 0, ruler, width, height - ruler);
    for (const tick of data.ticks) {
      const at = rail + tick.minute * engine.scale - x;
      if (at >= rail && at < width) rect(ctx, tick.hour ? look.hour : look.half, at, ruler, 1, height - ruler);
    }
    for (let i = window.first; i < window.last; i++) {
      const top = ruler + i * rowHeight - y;
      const channel = engine.channels[i]!;
      if (horizontal) {
        ctx.save();
        ctx.translate(0, top);
        this.row(ctx, engine, i);
        ctx.restore();
        continue;
      }
      // During vertical motion, only the departing and arriving selections
      // need a different row bitmap.
      const selection = i === engine.index ? engine.cell()?.id ?? engine.gap(i, engine.minute)?.from ?? 'empty' : '';
      const hover = this.hovered?.index === i ? this.hovered.programme ?? (this.hovered.rail ? 'rail' : '') : '';
      const cacheKey = `${channel.id}:${i === engine.index && this.railFocused ? 'rail' : selection}:${hover}`;
      const row = engine.rows.get(channel.id);
      const logo = this.image(channel.logo);
      const failure = engine.channelFailure(channel);
      let cached = this.rows.get(cacheKey);
      if (cached?.row !== row || cached?.channel !== channel || cached?.logo !== logo || cached?.failure !== failure) {
        const bitmap = canvas.ownerDocument.createElement('canvas');
        bitmap.width = physicalWidth;
        bitmap.height = Math.ceil(rowHeight * dpr);
        const rowContext = bitmap.getContext('2d')!;
        rowContext.scale(dpr, dpr);
        rowContext.direction = 'ltr';
        this.row(rowContext, engine, i);
        if (this.rows.size >= CACHE_ROWS && !cached) this.rows.delete(this.rows.keys().next().value!);
        cached = { bitmap, channel, row, logo, failure };
        this.rows.set(cacheKey, cached);
      }
      ctx.drawImage(cached.bitmap, 0, top, width, rowHeight);
    }
    if (data.now >= 0 && nowX >= 0 && nowX < width - rail) rect(ctx, look.now, rail + nowX, ruler, 1, height - ruler);
    ctx.restore();
    rect(ctx, look.ruler, 0, 0, width, ruler);
    rect(ctx, look.rail, 0, 0, rail, ruler);
    rect(ctx, look.edge, rail - 1, 0, 1, height);
    rect(ctx, look.edge, 0, ruler - 1, width, 1);
    const visibleDay = viewportGuideDay(data.days, data.startsAt, x / engine.scale, data.now);
    const dayLabel = (data.web?.small ? visibleDay?.shortLabel : visibleDay?.label) ?? data.dayLabel;
    this.text(ctx, data.naturalCorner ? dayLabel : dayLabel.toLocaleUpperCase(), 20, ruler / 2, rail - 30, look.inkSecondary, 12, 650);
    ctx.font = this.font(650, 12);
    const pillWidth = this.measure(ctx, data.nowLabel) + 16;
    const pillHeight = 23 * this.textScale;
    const pin = nowPillOffset(nowX, width - rail, pillWidth);
    let taken = -Infinity;
    for (const tick of data.ticks) {
      const at = tick.minute * engine.scale - x;
      if (at < 0 || at >= width - rail) continue;
      rect(ctx, tick.hour ? look.edgeStrong : look.edge, rail + at, ruler - (tick.hour ? 10 : 6), 1, tick.hour ? 10 : 6);
      const slim = data.web?.touch && data.web.small;
      const weight = tick.hour ? 650 : 500;
      ctx.font = this.font(weight, 12);
      const position = (label: string) => {
        const labelWidth = Math.ceil(this.measure(ctx, label));
        const labelLeft = slim ? guideRulerLabelOffset(at, labelWidth, width - rail, pin,
          nowX >= 0 && nowX < width - rail ? pillWidth : 0, taken) : at + 10;
        if (labelLeft === null || labelLeft + labelWidth > width - rail ||
            labelWidth > 82 * this.textScale ||
            !slim && data.now >= 0 && !rulerLabelVisible(labelLeft, labelWidth, pin, pillWidth)) return;
        return { label, labelWidth, labelLeft };
      };
      const placement = tick.label ? position(tick.label) ?? position(shortGuideClock(tick.label)) : undefined;
      if (placement) taken = placement.labelLeft + placement.labelWidth;
      if (placement) this.text(ctx, placement.label, rail + placement.labelLeft, ruler / 2, placement.labelWidth,
        tick.hour ? look.ink : look.inkQuiet, 12, weight, true);
    }
    if (data.now >= 0 && nowX >= 0 && nowX < width - rail) {
      round(ctx, rail + pin, (ruler - pillHeight) / 2, pillWidth, pillHeight, pillHeight / 2);
      ctx.fillStyle = look.now;
      ctx.fill();
      this.text(ctx, data.nowLabel, rail + pin + 8, ruler / 2, pillWidth - 15, look.liveInk, 12, 650);
    }
    this.previous = { data, channels: engine.channels, generation: this.generation, hovered: this.hovered,
      width, height, dpr, x, y, index: engine.index };
    return true;
  }
}
