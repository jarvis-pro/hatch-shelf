import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { parseBookLink, parseLibraryLink } from '@shelf/spec';
import type { FromReader, ReaderPosition, ReaderTheme, ToReader, TocItem } from '../../../mobile/src/reader/bridge';
import type { BookContent, LibBook } from '../../shared/types';
import { api, bookFileUrl, coverUrl } from './api';
import { boxOf, COVER_RADIUS, EASE_OUT, FADE_MS, fadeIn, fly, MORPH_MS, SHIFT_MS, slideFrom, token, visible, type Box, type MorphBack, type MorphOrigin } from './morph';
import { reducedMotion } from './motion';
import { TextCover } from './TextCover';
import type { Notice } from './Toast';

/** 想打开的位置：哪本书，可选到哪一章、哪一节或滚到哪儿（跨书链接、「接着读」、返回上一本都会带） */
export interface ReadTarget {
  id: string;
  file?: string;
  anchor?: string;
  ratio?: number;
}

/**
 * 字号、行距、代码折行用手机的默认值（apps/mobile/src/reader/theme.ts），Dock 里不调。
 * 别加回顶栏的字号和翻章按钮：章标题、第几章和侧栏、正文里的 CHAPTER 标题重复，用户拍板去掉；翻章用侧栏、← → 和「接着读」
 */
const FONT_SIZE = 16;
const LINE_HEIGHT = 1.85;

/** 返回上一本后多久之内正文排好，封面才飞回「接着读」卡片 */
const FLY_BACK_WITHIN = 600;

/** 这次打开页面后每本书读到第几章：回到同一本书时接着读 */
const lastChapter = new Map<string, number>();

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function useSystemDark() {
  const [dark, setDark] = useState(darkQuery.matches);
  useEffect(() => {
    const on = () => setDark(darkQuery.matches);
    darkQuery.addEventListener('change', on);
    return () => darkQuery.removeEventListener('change', on);
  }, []);
  return dark;
}

type ReaderWindow = Window & { __shelf?: { receive(msg: ToReader): void } };

/** 本章目录：换章时旧的那份留着收起来，新的那份等阅读器报上来再展开 */
interface TocState {
  idx: number;
  items: TocItem[];
}

/**
 * 在 Dock 里读书（README 第 5.2 节「在 Dock 里读书」，设计稿「Dock · 阅读（重设计 v2）」）：沉浸式，盖住顶栏和书库。
 * 左边章节栏（小封面、书名、进度、章节和本章目录），右边纸面是手机上同一份阅读器（iframe），
 * 按 apps/mobile/src/reader/bridge.ts 的消息驱动，渲染效果和手机一致。只读：不记进度、不做高亮和听书。
 * 过渡都是结构变形（morph.ts）：进来时纸面从封面（或详情框）长出来、封面飞到章节栏；换章时高亮块滑过去、目录按高度收放；
 * 「接着读」时卡片上的小封面飞进章节栏
 */
export function Reader({
  target,
  books,
  canBack,
  origin,
  leaving,
  onOpen,
  onBack,
  onNotice,
}: {
  target: ReadTarget;
  books: LibBook[];
  /** 是从另一本书跳过来的：返回回到那本书，否则回到书库 */
  canBack: boolean;
  /** 从书库的哪儿长出来；只在第一次挂上时用 */
  origin: MorphOrigin | null;
  /** 正在退回书库：章节栏淡出，纸面交给替身缩回封面 */
  leaving: boolean;
  /** 打开另一本书；here 是这本书此刻读到的位置，返回时回到这里 */
  onOpen(t: ReadTarget, here: Omit<ReadTarget, 'id'>): void;
  /** 返回；退回书库时带上纸面和封面的位置，书库那边把它们缩回原来那一格 */
  onBack(to?: MorphBack): void;
  onNotice(n: Notice): void;
}) {
  const root = useRef<HTMLElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [content, setContent] = useState<BookContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const [toc, setToc] = useState<TocState>({ idx: -1, items: [] });
  const [closingToc, setClosingToc] = useState<TocState | null>(null);
  const [anchor, setAnchor] = useState<string | undefined>();
  const dark = useSystemDark();
  const theme: ReaderTheme = { mode: dark ? 'dark' : 'light', fontSize: FONT_SIZE, lineHeight: LINE_HEIGHT, wrapCode: false };
  const themeRef = useRef(theme);
  themeRef.current = theme;
  /** 换章、换书后要恢复的位置；加载完就清掉 */
  const pendingRestore = useRef<ReaderPosition | undefined>(undefined);
  /** 已经显示过正文：之后换章、换书时正文先淡出再换 */
  const shown = useRef(false);
  /** 换章前高亮块的位置（分镜 ③） */
  const pillFrom = useRef<number | null>(null);
  /** 接着读：卡片上的小封面飞进章节栏（分镜 ④） */
  const flyIn = useRef<{ from: Box; src: string | null } | null>(null);
  /** 返回上一本：章节栏的封面飞回那张「接着读」卡片，等正文加载好再找卡片 */
  const flyBack = useRef<{ id: string; from: Box; src: string | null; at: number } | null>(null);

  const send = useCallback((msg: ToReader) => (frame.current?.contentWindow as ReaderWindow | null)?.__shelf?.receive(msg), []);

  const info = books.find((b) => b.id === target.id);
  const cover = info?.cover ? coverUrl(info.id, info.mtime) : null;

  // 分镜 ①：纸面从封面（或详情框）长出来，封面飞到章节栏，章节栏从左边滑进来；减少动态效果时整页淡入
  useLayoutEffect(() => {
    if (!origin || reducedMotion()) return fadeIn(root.current, { duration: FADE_MS });
    if (!panel.current || !slot.current) return;
    void fly({
      from: origin.shell,
      to: boxOf(panel.current),
      fill: [token(origin.fill), token('--paper-bg')],
      radius: [origin.radius, token('--r-xl')],
      shadow: ['none', token('--e-2')],
      hide: [panel.current],
    });
    if (origin.cover && origin.src) {
      void fly({ from: origin.cover, to: boxOf(slot.current), src: origin.src, radius: [COVER_RADIUS, '2px 4px 4px 2px'], hide: [slot.current] });
    }
    fadeIn(rail.current, { dx: -16, delay: 140, duration: MORPH_MS - 140 });
    // 只在挂上时长一次
  }, []);

  // 换书：取章节清单，定到要打开的那一章（没指定就接着上次读到的）
  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setError(null);
    api
      .book(target.id)
      .then((c) => {
        if (cancelled) return;
        const at = target.file ? c.chapters.findIndex((ch) => ch.file === target.file) : -1;
        pendingRestore.current = target.anchor ? { scrollRatio: 0, anchor: target.anchor } : target.ratio !== undefined ? { scrollRatio: target.ratio } : undefined;
        pillFrom.current = null;
        setClosingToc(null);
        setIdx(at >= 0 ? at : Math.min(lastChapter.get(c.id) ?? 0, c.chapters.length - 1));
        setContent(c);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [target]);

  // 分镜 ④：换了书，卡片上的小封面飞进章节栏，旧封面往下沉着淡出；书名和章节交叉淡化
  useLayoutEffect(() => {
    const go = flyIn.current;
    flyIn.current = null;
    if (!go || !slot.current) return;
    const to = boxOf(slot.current);
    if (go.src) void fly({ from: go.from, to, src: go.src, radius: ['3px', '2px 4px 4px 2px'], hide: [slot.current] });
    fadeIn(rail.current?.querySelector<HTMLElement>('.reader-book-text'), { dy: 6, delay: 120 });
  }, [target]);

  // 新书的章节清单到了：章节列表淡进来
  useLayoutEffect(() => {
    if (content) fadeIn(rail.current?.querySelector<HTMLElement>('.reader-chapters'), { duration: FADE_MS });
  }, [content]);

  // 阅读器就绪、换书或换章时加载正文：已经显示过正文的，先淡出、换好再淡入（分镜 ③ 的正文交叉淡化，不缩放不位移）
  useEffect(() => {
    if (!ready || !content) return;
    const ch = content.chapters[idx];
    if (!ch) return;
    let cancelled = false;
    lastChapter.set(content.id, idx);
    const el = frame.current;
    api
      .chapter(content.id, ch.file)
      .then(async (markdown) => {
        if (cancelled) return;
        const out = shown.current && el ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS / 2, fill: 'forwards' }) : null;
        await out?.finished.catch(() => undefined);
        if (cancelled) return out?.cancel();
        const restore = pendingRestore.current;
        pendingRestore.current = undefined;
        setToc({ idx, items: [] });
        setAnchor(undefined);
        send({
          type: 'load',
          markdown,
          bookBaseUrl: bookFileUrl(content.id, ''),
          theme: themeRef.current,
          restore,
          chapterNo: idx + 1,
          highlights: [],
          next: idx === content.chapters.length - 1 && content.next.length ? content.next : undefined,
        });
        out?.cancel();
        if (shown.current) el?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: EASE_OUT });
        shown.current = true;
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [ready, content, idx, send]);

  const themeKey = JSON.stringify(theme);
  const sentTheme = useRef(themeKey);
  useEffect(() => {
    if (!ready || sentTheme.current === themeKey) return;
    sentTheme.current = themeKey;
    send({ type: 'setTheme', theme: themeRef.current });
  }, [themeKey, ready, send]);

  const goTo = useCallback(
    (next: number, to?: string) => {
      if (!content || next < 0 || next >= content.chapters.length) return;
      if (next === idx) {
        if (to) send({ type: 'scrollTo', anchor: to });
        return;
      }
      // 记下高亮块现在的位置，旧章目录交给收起的那份
      pillFrom.current = rail.current?.querySelector('.reader-chapter .reader-pill')?.getBoundingClientRect().top ?? null;
      setClosingToc(toc.idx === idx && toc.items.length && !reducedMotion() ? toc : null);
      pendingRestore.current = to ? { scrollRatio: 0, anchor: to } : undefined;
      setIdx(next);
    },
    [content, idx, send, toc],
  );

  // 分镜 ③：高亮块从旧章滑到新章。旧章目录在子组件里已经开始收起，这里量到的是收起起点时的位置，两段一起走到终点
  useLayoutEffect(() => {
    const from = pillFrom.current;
    pillFrom.current = null;
    const pill = rail.current?.querySelector<HTMLElement>('.reader-chapter .reader-pill');
    if (from === null || !pill) return;
    pill.closest('.reader-chapter')?.scrollIntoView({ block: 'nearest' });
    slideFrom(pill, from - pill.getBoundingClientRect().top);
  }, [idx]);

  // 旧章目录收完就拿掉
  useEffect(() => {
    if (!closingToc) return;
    const id = setTimeout(() => setClosingToc(null), SHIFT_MS);
    return () => clearTimeout(id);
  }, [closingToc]);

  /** 正文此刻滚到哪儿（0–1）：打开别的书时记下，返回时回到这里。直接读 iframe（同源），阅读器报的位置要停下 400ms 才发 */
  const scrollRatio = useCallback(() => {
    const w = frame.current?.contentWindow;
    const max = w ? w.document.documentElement.scrollHeight - w.innerHeight : 0;
    return w && max > 0 ? Math.min(1, w.scrollY / max) : 0;
  }, []);

  /** 「接着读」卡片上那本书的小封面（在 iframe 里，换算成窗口坐标）；正文里的跨书链接没有封面 */
  const nextCover = useCallback((id: string) => {
    const doc = frame.current?.contentDocument;
    const box = frame.current?.getBoundingClientRect();
    const el = doc?.querySelector<HTMLElement>(`a.next-book[href="../${CSS.escape(id)}/"] .next-cover`);
    if (!el || !box) return null;
    const r = boxOf(el);
    return { el, box: { ...r, left: r.left + box.left, top: r.top + box.top }, src: el.querySelector('img')?.currentSrc ?? null };
  }, []);

  /** 书库里的书按路径或 id 找；找不到时提示，不跳 */
  const openBook = useCallback(
    (book: LibBook | undefined, label: string, file?: string, to?: string) => {
      if (!book) return onNotice({ text: '书库里没有这本书', sub: label || undefined, tone: 'error', icon: 'alert' });
      if (book.id === content?.id) {
        const at = file ? content.chapters.findIndex((c) => c.file === file) : idx;
        return goTo(at >= 0 ? at : idx, to);
      }
      const card = nextCover(book.id);
      if (card && visible(card.box) && !reducedMotion()) {
        flyIn.current = { from: card.box, src: card.src };
        // 旧封面往下沉着淡出
        if (slot.current) {
          const at = boxOf(slot.current);
          void fly({ from: at, to: { ...at, top: at.top + 12 }, src: cover ?? undefined, radius: ['2px 4px 4px 2px', '2px 4px 4px 2px'], opacity: [1, 0], duration: SHIFT_MS });
        }
      }
      onOpen({ id: book.id, file, anchor: to }, { file: content?.chapters[idx]?.file, ratio: scrollRatio() });
    },
    [content, cover, goTo, idx, nextCover, onNotice, onOpen, scrollRatio],
  );

  const back = useCallback(() => {
    if (leaving) return;
    if (canBack) {
      if (slot.current) flyBack.current = { id: target.id, from: boxOf(slot.current), src: cover, at: performance.now() };
      return onBack();
    }
    onBack(panel.current && slot.current ? { id: target.id, panel: boxOf(panel.current), cover: boxOf(slot.current), src: cover } : undefined);
  }, [canBack, cover, leaving, onBack, target.id]);

  const onMessage = useCallback(
    (msg: FromReader) => {
      switch (msg.type) {
        case 'ready':
          sentTheme.current = JSON.stringify(themeRef.current);
          setReady(true);
          break;
        case 'toc':
          setToc({ idx, items: msg.items });
          break;
        case 'rendered': {
          // 返回上一本：正文排好、滚回原来的位置了，章节栏的封面飞回「接着读」卡片
          const go = flyBack.current;
          flyBack.current = null;
          if (go) {
            requestAnimationFrame(() => {
              // 卡片就是上次离开的地方；图片晚到把正文撑长了的话，按比例恢复会差一点，直接把卡片滚进来
              const seen = nextCover(go.id);
              if (seen && !visible(seen.box)) seen.el.scrollIntoView({ block: 'center' });
              const card = seen && nextCover(go.id);
              // 正文等图片可能要一两秒：隔得太久再飞，和按返回对不上，就只把卡片滚进来
              const late = performance.now() - go.at > FLY_BACK_WITHIN;
              if (card && visible(card.box) && go.src && !late) void fly({ from: go.from, to: card.box, src: go.src, radius: ['2px 4px 4px 2px', '3px'], duration: MORPH_MS, hide: [card.el] });
            });
          }
          break;
        }
        case 'position':
          setAnchor(msg.position.anchor);
          break;
        case 'link': {
          // 书库里的原稿：跨书链接按路径写（../../分组/书名/…）；本书章节、外链和手机上一样（@shelf/spec 的 parseBookLink）
          const lib = parseLibraryLink(msg.href);
          if (lib) return openBook(books.find((b) => b.relPath.normalize('NFC') === lib.path), msg.text, lib.file, lib.anchor);
          const link = parseBookLink(msg.href);
          if (link?.kind === 'external') {
            if (/^https?:/i.test(link.url)) window.open(link.url, '_blank', 'noopener,noreferrer');
          } else if (link?.kind === 'book') {
            openBook(books.find((b) => b.id === link.bookId), msg.text, link.file, link.anchor);
          } else if (link?.kind === 'chapter' && content) {
            const at = content.chapters.findIndex((c) => c.file === link.file);
            if (at >= 0) goTo(at, link.anchor);
          }
          break;
        }
        case 'error':
          console.warn('[reader]', msg.message);
          break;
      }
    },
    [books, content, goTo, idx, nextCover, openBook],
  );

  // 阅读器的消息经 server/reader.ts 注入的垫片转成 postMessage；只认自己这个 iframe 发来的
  const handler = useRef(onMessage);
  handler.current = onMessage;
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== location.origin) return;
      const raw = (e.data as { shelfReader?: unknown } | null)?.shelfReader;
      if (typeof raw === 'string') handler.current(JSON.parse(raw) as FromReader);
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);

  // ← → 换章，Esc 返回；焦点在 iframe 里时按键归阅读器
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof HTMLElement && e.target.tagName === 'INPUT')) return;
      if (e.key === 'ArrowLeft') goTo(idx - 1);
      else if (e.key === 'ArrowRight') goTo(idx + 1);
      else if (e.key === 'Escape') back();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [back, goTo, idx]);

  // 本章目录只列 H2、H3：H1 就是章标题，已经在章节列表里
  const sections = (items: TocItem[]) => items.filter((t) => t.level > 1);
  const total = content?.chapters.length ?? 0;
  const title = content?.title ?? info?.title ?? '';
  const subtitle = content?.subtitle ?? info?.subtitle;

  return (
    <main className={`main reader${leaving ? ' leaving' : ''}`} ref={root}>
      <nav className="sidebar reader-side" aria-label="章节" ref={rail}>
        <button className="item reader-back" onClick={back}>
          <ChevronLeft size={15} />
          <span className="name">{canBack ? '返回上一本' : '书库'}</span>
        </button>
        <div className="reader-book">
          <span className="reader-cover" ref={slot}>
            {cover ? <img className="cover in" src={cover} alt="" /> : <TextCover id={target.id} title={title} />}
          </span>
          <div className="reader-book-text">
            <b>{title}</b>
            {subtitle && <span>{subtitle}</span>}
            {total > 0 && (
              <div className="reader-progress">
                <span>
                  第 {idx + 1} / {total} 章
                </span>
                <i>
                  <b style={{ width: `${((idx + 1) / total) * 100}%` }} />
                </i>
              </div>
            )}
          </div>
        </div>
        <div className="label">目录</div>
        <div className="reader-chapters">
          {content?.chapters.map((c, i) => {
            const open = toc.idx === i && i === idx ? sections(toc.items) : [];
            const closing = closingToc?.idx === i && i !== idx ? sections(closingToc.items) : [];
            return (
              <div key={c.file} className="reader-chapter">
                <button className={`item ${i === idx ? 'on' : ''}`} onClick={() => goTo(i)} title={c.title}>
                  {i === idx && <span className="reader-pill" />}
                  <span className="count">{String(i + 1).padStart(2, '0')}</span>
                  <span className="name">{c.title}</span>
                </button>
                {open.length > 0 && <TocBlock key={`open-${toc.idx}`} items={open} anchor={anchor} onPick={(a) => send({ type: 'scrollTo', anchor: a })} />}
                {closing.length > 0 && <TocBlock key={`closing-${closingToc?.idx}`} items={closing} closing />}
              </div>
            );
          })}
        </div>
        <p className="reader-keys">← → 换章 · Esc {canBack ? '回上一本' : '回书库'}</p>
      </nav>
      <section className="panel reader-panel" ref={panel}>
        {error && <p className="reader-error">{error}</p>}
        <iframe ref={frame} className="reader-frame" src="/api/reader" title="正文" />
      </section>
    </main>
  );
}

/**
 * 一章的小节目录：挂上时高度从 0 展开，closing 时收到 0（分镜 ③）。内容不缩放，外框裁切着露出来；
 * 收起的那份只是摆样子，不接点击
 */
function TocBlock({ items, anchor, closing, onPick }: { items: TocItem[]; anchor?: string; closing?: boolean; onPick?(anchor: string): void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion()) return;
    const h = el.getBoundingClientRect().height;
    const frames = [
      { height: '0px', opacity: 0 },
      { height: `${h}px`, opacity: 1 },
    ];
    el.animate(closing ? frames.reverse() : frames, { duration: SHIFT_MS, easing: EASE_OUT, fill: closing ? 'forwards' : 'none' });
  }, [closing]);
  return (
    <div className="reader-toc" ref={ref} aria-hidden={closing || undefined}>
      <div className="reader-toc-in">
        {items.map((t) => (
          <button
            key={t.anchor}
            className={`toc-item level-${t.level} ${!closing && t.anchor === anchor ? 'on' : ''}`}
            tabIndex={closing ? -1 : undefined}
            onClick={() => onPick?.(t.anchor)}
            title={t.text}
          >
            {t.text}
          </button>
        ))}
      </div>
    </div>
  );
}
