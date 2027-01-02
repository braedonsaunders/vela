import { GUIDE_NAME_AGAIN, GUIDE_NAME_END_PAUSE, GUIDE_NAME_REST, guideNameTravel } from '../name-motion';

export type NameSlot = {
  name: string; left: number; top: number; width: number; height: number;
  font: string; colour: string; wrap?: { lineHeight: string; wordBreak: string; overflowWrap: string }; background?: string; alignRight?: boolean; source?: HTMLElement;
};

/** The shared guide has one caption overlay. Only its text transform runs during the glide. */
export class WebGuideNameMotion {
  private candidate: string | undefined;
  private timer: number | undefined;
  private animation: Animation | undefined;
  private clip: HTMLDivElement | undefined;
  private text: HTMLSpanElement | undefined;
  private source: HTMLElement | undefined;
  private sourceOpacity = '';

  constructor(private readonly root: HTMLElement) {}

  rest(candidate: string | undefined, read: () => NameSlot | undefined) {
    if (candidate === this.candidate) return;
    this.stop();
    if (candidate === undefined) return;
    this.candidate = candidate;
    this.wait(read, GUIDE_NAME_REST);
  }

  private wait(read: () => NameSlot | undefined, delay: number) {
    this.timer = this.root.ownerDocument.defaultView!.setTimeout(() => {
      this.timer = undefined;
      const slot = read();
      if (slot) this.start(slot, () => this.wait(read, GUIDE_NAME_AGAIN));
    }, delay);
  }

  stop() {
    if (this.candidate === undefined) return;
    this.candidate = undefined;
    if (this.timer !== undefined) this.root.ownerDocument.defaultView!.clearTimeout(this.timer);
    this.timer = undefined;
    this.clear();
  }

  private clear() {
    if (this.animation) {
      this.animation.onfinish = null;
      this.animation.cancel();
      this.animation = undefined;
    }
    if (this.clip) this.clip.hidden = true;
    if (this.source) this.source.style.opacity = this.sourceOpacity;
    this.source = undefined;
  }

  private start(slot: NameSlot, again: () => void) {
    if (!this.root.isConnected || slot.width <= 0 || slot.height <= 0) return;
    if (!this.clip || !this.text) {
      this.clip = this.root.ownerDocument.createElement('div');
      this.text = this.root.ownerDocument.createElement('span');
      this.clip.setAttribute('aria-hidden', 'true');
      Object.assign(this.clip.style, {
        position: 'absolute', overflow: 'hidden', pointerEvents: 'none', zIndex: '2',
        contain: 'layout paint style',
      });
      Object.assign(this.text.style, {
        position: 'absolute', width: 'max-content', whiteSpace: 'pre', top: '0',
      });
      this.clip.append(this.text);
      this.root.append(this.clip);
    }
    const { clip, text } = this;
    Object.assign(clip.style, {
      left: `${slot.left}px`, top: `${slot.top}px`,
      width: `${slot.width}px`, height: `${slot.height}px`, background: slot.background ?? 'transparent',
      visibility: 'hidden', maskImage: 'none',
    });
    Object.assign(text.style, {
      font: slot.font, lineHeight: `${slot.height}px`, color: slot.colour,
      left: slot.alignRight ? 'auto' : '0', right: slot.alignRight ? '0' : 'auto',
    });
    text.dir = 'auto';
    text.textContent = slot.name;
    clip.hidden = false;
    if (slot.wrap) {
      Object.assign(text.style, {
        width: `${slot.width}px`, lineHeight: slot.wrap.lineHeight,
        whiteSpace: 'normal', wordBreak: slot.wrap.wordBreak, overflowWrap: slot.wrap.overflowWrap,
      });
      const fits = text.offsetHeight <= Math.ceil(slot.height);
      Object.assign(text.style, { width: 'max-content', whiteSpace: 'pre', lineHeight: `${slot.height}px` });
      if (fits) { clip.hidden = true; return; }
    }
    const width = Number.parseFloat(this.root.ownerDocument.defaultView!.getComputedStyle(text).width);
    const travel = guideNameTravel(width, slot.width);
    if (!travel || typeof text.animate !== 'function') { clip.hidden = true; return; }
    const offset = slot.alignRight ? travel.distance : -travel.distance;
    const end = `translate3d(${offset}px, 0, 0)`;
    const origin = 'translate3d(0, 0, 0)';
    const ease = 'cubic-bezier(.35, 0, .65, 1)';
    const duration = travel.duration * 2 + GUIDE_NAME_END_PAUSE;
    const edge = Math.min(8, slot.width / 4);
    clip.style.maskImage = `linear-gradient(to right, transparent, black ${edge}px, black calc(100% - ${edge}px), transparent)`;
    // Keep an opaque backing on the canvas version so its ellipsis never shows through the edge mask.
    if (slot.background) {
      clip.style.maskImage = 'none';
      clip.style.setProperty('--name-fade', slot.background);
      if (clip.childElementCount === 1) {
        const fade = this.root.ownerDocument.createElement('div');
        Object.assign(fade.style, { position: 'absolute', inset: '0',
          background: 'linear-gradient(to right, var(--name-fade), transparent 8px, transparent calc(100% - 8px), var(--name-fade))' });
        clip.append(fade);
      }
    }
    this.source = slot.source;
    if (this.source) {
      this.sourceOpacity = this.source.style.opacity;
      this.source.style.opacity = '0';
    }
    clip.style.visibility = 'visible';
    this.animation = text.animate([
      { transform: origin, offset: 0, easing: ease },
      { transform: end, offset: travel.duration / duration },
      { transform: end, offset: (travel.duration + GUIDE_NAME_END_PAUSE) / duration, easing: ease },
      { transform: origin, offset: 1 },
    ], duration);
    this.animation.onfinish = () => { this.clear(); again(); };
  }

  dispose() { this.stop(); this.clip?.remove(); }
}
