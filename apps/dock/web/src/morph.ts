import { reducedMotion } from './motion';

/**
 * 阅读相关的结构变形（README 第 5.2 节「Dock 轻动效」、设计稿「Dock · 阅读（重设计 v2）」分镜 ①–④）：
 * 元素从原来的位置和形状连续变到目标，不做统一的缩放弹出。
 * 做法是在 body 上放一层不接点击的替身（外框或封面图），从起点的矩形飞到终点的矩形，飞的时候把真身藏起来，落位后换回真身。
 * 不用 View Transition 的原因同 motion.ts：过渡期间被捕获的区域点不中
 */

/** 封面展开成阅读页、接着读的封面飞行：和设计稿一致的 420ms */
export const MORPH_MS = 420;
/** 换章：高亮滑动、目录收放，和 --dur-slow 一致 */
export const SHIFT_MS = 320;
/** 减少动态效果时一律改成这么长的交叉淡化，和 --dur-exit 一致 */
export const FADE_MS = 160;
export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/** 矩形有没有一部分在窗口里：滚出去的封面不飞，直接淡入淡出 */
export const visible = (b: Box) => b.width > 0 && b.height > 0 && b.top < window.innerHeight && b.top + b.height > 0;

const place = (b: Box) => ({ left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px` });

export interface Flight {
  from: Box;
  to: Box;
  /** 封面图的地址；不给就是一块纯色外框（纸面、详情框） */
  src?: string;
  /** 外框的底色和圆角（CSS 值），起点、终点各一个 */
  fill?: [string, string];
  radius?: [string, string];
  shadow?: [string, string];
  opacity?: [number, number];
  duration?: number;
  delay?: number;
  /** 飞的时候藏起来的真身（目标位置上的元素），落位后放出来 */
  hide?: (HTMLElement | null | undefined)[];
}

/**
 * 放一个替身从 from 飞到 to，结束后移除。减少动态效果时不飞，直接返回。
 * 替身不接点击，飞的途中底下的界面照常能点
 */
export function fly(f: Flight): Promise<void> {
  if (reducedMotion()) return Promise.resolve();
  const ghost = document.createElement(f.src ? 'img' : 'div');
  ghost.className = `morph-ghost${f.src ? ' morph-cover' : ''}`;
  if (ghost instanceof HTMLImageElement && f.src) ghost.src = f.src;
  Object.assign(ghost.style, place(f.from), {
    background: f.fill?.[0] ?? '',
    borderRadius: f.radius?.[0] ?? '',
    boxShadow: f.shadow?.[0] ?? '',
  });
  document.body.append(ghost);
  const hidden = (f.hide ?? []).filter((el): el is HTMLElement => !!el);
  for (const el of hidden) el.style.visibility = 'hidden';
  const frame = (b: Box, i: 0 | 1): Keyframe => ({
    ...place(b),
    ...(f.fill && { background: f.fill[i] }),
    ...(f.radius && { borderRadius: f.radius[i] }),
    ...(f.shadow && { boxShadow: f.shadow[i] }),
    ...(f.opacity && { opacity: f.opacity[i] }),
  });
  const anim = ghost.animate([frame(f.from, 0), frame(f.to, 1)], {
    duration: f.duration ?? MORPH_MS,
    delay: f.delay ?? 0,
    easing: EASE_OUT,
    fill: 'both',
  });
  const done = () => {
    for (const el of hidden) el.style.visibility = '';
    ghost.remove();
  };
  return anim.finished.then(done, done);
}

/** 取 styles.css 里的颜色 token（替身的起止底色要写成具体值才能插值） */
export const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** 元素淡入（可带一点位移）；减少动态效果时只淡入，不位移 */
export function fadeIn(el: HTMLElement | null | undefined, opts: { delay?: number; duration?: number; dx?: number; dy?: number } = {}) {
  if (!el) return;
  const still = reducedMotion();
  const from: Keyframe = { opacity: 0 };
  if (!still && (opts.dx || opts.dy)) from.transform = `translate(${opts.dx ?? 0}px, ${opts.dy ?? 0}px)`;
  el.animate([from, { opacity: 1, transform: 'none' }], {
    duration: still ? FADE_MS : (opts.duration ?? SHIFT_MS),
    delay: still ? 0 : (opts.delay ?? 0),
    easing: EASE_OUT,
    fill: 'backwards',
  });
}

/** 元素从 dy 的位移滑回原位（换章时的高亮块）；减少动态效果时直接到位 */
export function slideFrom(el: HTMLElement | null | undefined, dy: number, duration = SHIFT_MS) {
  if (!el || reducedMotion() || Math.abs(dy) < 1) return;
  el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration, easing: EASE_OUT });
}

/** 进阅读页时从哪儿长出来（分镜 ①、②）：外框的起点（封面或详情框）和封面图的起点 */
export interface MorphOrigin {
  shell: Box;
  /** 外框起点的圆角和底色 token */
  radius: string;
  fill: string;
  cover: Box | null;
  src: string | null;
}

/** 退回书库时缩回哪本书（分镜 ① 倒放）：纸面和章节栏封面此刻的位置 */
export interface MorphBack {
  id: string;
  panel: Box;
  cover: Box | null;
  src: string | null;
}

export const COVER_RADIUS = '3px 6px 6px 3px';
