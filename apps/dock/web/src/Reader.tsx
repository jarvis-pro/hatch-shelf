import { ArrowLeft, ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { parseBookLink, parseLibraryLink } from '@shelf/spec';
import type { FromReader, ReaderTheme, ToReader, TocItem } from '../../../mobile/src/reader/bridge';
import type { BookContent, LibBook } from '../../shared/types';
import { api, bookFileUrl, saved } from './api';
import type { Notice } from './Toast';

/** 想打开的位置：哪本书，可选到哪一章、哪一节（跨书链接、「接着读」都会带） */
export interface ReadTarget {
  id: string;
  file?: string;
  anchor?: string;
}

/** 字号刻度与手机设置页一致（apps/mobile/src/reader/theme.ts 的 FONT_SIZES），默认也是 16 */
const FONT_SIZES = [14, 16, 18, 20, 22, 24];
const DEFAULT_FONT = 16;
/** 行距、代码折行沿用手机的默认值 */
const LINE_HEIGHT = 1.85;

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

/**
 * 在 Dock 里读书（README 第 5.2 节「在 Dock 里读书」）：左边章节和本章目录，右边是手机上同一份阅读器（iframe），
 * 按 apps/mobile/src/reader/bridge.ts 的消息驱动，渲染效果和手机一致。只读：不记进度、不做高亮和听书
 */
export function Reader({
  target,
  books,
  canBack,
  onOpen,
  onBack,
  onNotice,
}: {
  target: ReadTarget;
  books: LibBook[];
  /** 是从另一本书跳过来的：返回回到那本书，否则回到书库 */
  canBack: boolean;
  onOpen(t: ReadTarget): void;
  onBack(): void;
  onNotice(n: Notice): void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [content, setContent] = useState<BookContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [anchor, setAnchor] = useState<string | undefined>();
  const [fontSize, setFontSize] = useState(() => Number(saved.get('readerFont')) || DEFAULT_FONT);
  const dark = useSystemDark();
  const theme: ReaderTheme = { mode: dark ? 'dark' : 'light', fontSize, lineHeight: LINE_HEIGHT, wrapCode: false };
  const themeRef = useRef(theme);
  themeRef.current = theme;
  /** 换章后要滚到的小节；加载完就清掉 */
  const pendingAnchor = useRef<string | undefined>(undefined);

  const send = useCallback((msg: ToReader) => (frame.current?.contentWindow as ReaderWindow | null)?.__shelf?.receive(msg), []);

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
        pendingAnchor.current = target.anchor;
        setIdx(at >= 0 ? at : Math.min(lastChapter.get(c.id) ?? 0, c.chapters.length - 1));
        setContent(c);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [target]);

  // 阅读器就绪、换书或换章时加载正文；主题变化走 setTheme，不重新加载
  useEffect(() => {
    if (!ready || !content) return;
    const ch = content.chapters[idx];
    if (!ch) return;
    let cancelled = false;
    lastChapter.set(content.id, idx);
    api
      .chapter(content.id, ch.file)
      .then((markdown) => {
        if (cancelled) return;
        const to = pendingAnchor.current;
        pendingAnchor.current = undefined;
        setToc([]);
        setAnchor(undefined);
        send({
          type: 'load',
          markdown,
          bookBaseUrl: bookFileUrl(content.id, ''),
          theme: themeRef.current,
          restore: to ? { scrollRatio: 0, anchor: to } : undefined,
          chapterNo: idx + 1,
          highlights: [],
          next: idx === content.chapters.length - 1 && content.next.length ? content.next : undefined,
        });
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
      pendingAnchor.current = to;
      setIdx(next);
    },
    [content, idx, send],
  );

  /** 书库里的书按路径或 id 找；找不到时提示，不跳 */
  const openBook = useCallback(
    (book: LibBook | undefined, label: string, file?: string, to?: string) => {
      if (!book) return onNotice({ text: '书库里没有这本书', sub: label || undefined, tone: 'error', icon: 'alert' });
      if (book.id === content?.id) {
        const at = file ? content.chapters.findIndex((c) => c.file === file) : idx;
        return goTo(at >= 0 ? at : idx, to);
      }
      onOpen({ id: book.id, file, anchor: to });
    },
    [content, goTo, idx, onNotice, onOpen],
  );

  const onMessage = useCallback(
    (msg: FromReader) => {
      switch (msg.type) {
        case 'ready':
          sentTheme.current = JSON.stringify(themeRef.current);
          setReady(true);
          break;
        case 'toc':
          setToc(msg.items);
          break;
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
    [books, content, goTo, openBook],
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
      else if (e.key === 'Escape') onBack();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [goTo, idx, onBack]);

  const changeFont = (delta: 1 | -1) => {
    const i = FONT_SIZES.indexOf(fontSize);
    const next = FONT_SIZES[Math.max(0, Math.min(FONT_SIZES.length - 1, (i < 0 ? FONT_SIZES.indexOf(DEFAULT_FONT) : i) + delta))];
    setFontSize(next);
    saved.set('readerFont', String(next));
  };

  const info = books.find((b) => b.id === target.id);
  const chapter = content?.chapters[idx];
  // 本章目录只列 H2、H3：H1 就是章标题，已经在章节列表里
  const sections = toc.filter((t) => t.level > 1);

  return (
    <main className="main reader">
      <nav className="sidebar reader-side" aria-label="章节">
        <button className="item reader-back" onClick={onBack}>
          <ArrowLeft size={14} />
          <span className="name">{canBack ? '返回上一本' : '返回书库'}</span>
        </button>
        <div className="reader-book">
          <b>{content?.title ?? info?.title ?? ''}</b>
          {(content?.subtitle ?? info?.subtitle) && <span>{content?.subtitle ?? info?.subtitle}</span>}
        </div>
        <div className="label">目录</div>
        {content?.chapters.map((c, i) => (
          <div key={c.file} className="reader-chapter">
            <button className={`item ${i === idx ? 'on' : ''}`} onClick={() => goTo(i)} title={c.title}>
              <span className="count">{String(i + 1).padStart(2, '0')}</span>
              <span className="name">{c.title}</span>
            </button>
            {i === idx && sections.length > 0 && (
              <div className="reader-toc">
                {sections.map((t) => (
                  <button
                    key={t.anchor}
                    className={`toc-item level-${t.level} ${t.anchor === anchor ? 'on' : ''}`}
                    onClick={() => send({ type: 'scrollTo', anchor: t.anchor })}
                    title={t.text}
                  >
                    {t.text}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </nav>
      <section className="panel reader-panel">
        <div className="toolbar">
          <span className="title">{chapter?.title ?? ''}</span>
          {content && (
            <span className="dim">
              第 {idx + 1} / {content.chapters.length} 章
            </span>
          )}
          <span className="spacer" />
          <div className="reader-tools">
            <button onClick={() => changeFont(-1)} disabled={fontSize <= FONT_SIZES[0]} title="字号变小" aria-label="字号变小">
              <Minus size={14} />
            </button>
            <span className="reader-font">{fontSize}</span>
            <button onClick={() => changeFont(1)} disabled={fontSize >= FONT_SIZES[FONT_SIZES.length - 1]} title="字号变大" aria-label="字号变大">
              <Plus size={14} />
            </button>
          </div>
          <div className="reader-tools">
            <button onClick={() => goTo(idx - 1)} disabled={!content || idx === 0} title="上一章（←）" aria-label="上一章">
              <ChevronLeft size={16} />
            </button>
            <button onClick={() => goTo(idx + 1)} disabled={!content || idx >= content.chapters.length - 1} title="下一章（→）" aria-label="下一章">
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        {error && <p className="reader-error">{error}</p>}
        <iframe ref={frame} className="reader-frame" src="/api/reader" title="正文" />
      </section>
    </main>
  );
}
