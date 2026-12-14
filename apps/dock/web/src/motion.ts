import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Dock 的轻动效（README 第 5.2 节「Dock 轻动效」）。时长、缓动、位移都写在 styles.css 的 token 里，
 * 这里只放 CSS 做不了的三件事：卸载前留出退场时间、内容宽度变化时平滑变形、两次轮询之间给数字插值。
 * 没有用 View Transition：过渡的那 200ms 里被捕获的区域点不中，刚换完筛选就去点书会落空。
 */

/** 退场动画的时长，和 styles.css 的 --dur-exit 一致 */
export const EXIT_MS = 160;
const MORPH_MS = 320;
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * 值变成 null 之后再留 EXIT_MS：这段时间 shown 仍是最后一个值，leaving 为 true，用来播退场动画。
 * 传进来的值要在本组件自己重新渲染时保持不变（state、props 或字符串），不能是本组件里现写的 JSX。
 */
export function usePresence<T>(value: T | null): { shown: T | null; leaving: boolean } {
  const [shown, setShown] = useState<T | null>(value);
  const [leaving, setLeaving] = useState(false);
  if (value !== null) {
    if (value !== shown) setShown(value);
    if (leaving) setLeaving(false);
  } else if (shown !== null && !leaving) {
    setLeaving(true);
  }
  useEffect(() => {
    if (!leaving) return;
    const id = setTimeout(() => {
      setShown(null);
      setLeaving(false);
    }, EXIT_MS);
    return () => clearTimeout(id);
  }, [leaving]);
  return { shown, leaving };
}

/**
 * 宽度随内容变的元素（底部浮条、顶栏的手机胶囊）：内容换了之后宽度不跳，从原来的宽度过渡到新的。
 * 元素本身要 overflow: clip，过渡中多出来的内容才不会露在外面
 */
export function useMorphWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  /** 上一次量到的自然宽度，也就是正在进行的过渡的终点 */
  const last = useRef<number | null>(null);
  const anim = useRef<{ animation: Animation; from: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      last.current = null;
      return;
    }
    const morph = (from: number, to: number) => el.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: MORPH_MS, easing: EASE_OUT });
    // 要量内容的自然宽度，得先把进行中的过渡停掉；都在绘制之前完成，画面上看不出来
    const running = anim.current?.animation.playState === 'running' ? anim.current : null;
    const seen = running ? el.getBoundingClientRect().width : last.current;
    const elapsed = running?.animation.currentTime ?? 0;
    anim.current?.animation.cancel();
    anim.current = null;
    const to = el.getBoundingClientRect().width;
    const target = last.current;
    last.current = to;
    if (seen === null || reducedMotion()) return;
    if (running && target !== null && Math.abs(to - target) < 1) {
      // 只是过渡途中又渲染了一次，终点没变：从刚才的进度接着走，不重新起步
      const animation = morph(running.from, to);
      animation.currentTime = elapsed;
      anim.current = { animation, from: running.from };
    } else if (Math.abs(seen - to) >= 1) {
      // 新的终点：从此刻看到的宽度出发
      anim.current = { animation: morph(seen, to), from: seen };
    }
  });
  return ref;
}

/**
 * 进度每 400ms 才来一个新值：两次之间匀速走过去，进度条和百分比不再一格一格跳。
 * 每帧都会重新渲染，只在很小的组件里用
 */
export function useSmooth(target: number, ms = 400): number {
  const [value, setValue] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    const from = current.current;
    if (from === target) return;
    const t0 = performance.now();
    let id = 0;
    const step = (t: number) => {
      const k = reducedMotion() ? 1 : Math.min(1, (t - t0) / ms);
      current.current = from + (target - from) * k;
      setValue(current.current);
      if (k < 1) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [target, ms]);
  return value;
}
