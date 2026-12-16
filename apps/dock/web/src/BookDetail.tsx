import { AudioLines, BookOpen, Check, Copy, FolderOpen, Highlighter, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { explain, pushBytes, statusOf, type LibBook, type PhoneState } from '../../shared/types';
import { api, mb } from './api';
import { boxOf, EASE_OUT, type Box } from './morph';
import { EXIT_MS, reducedMotion } from './motion';

const WIDTH = 320;
const GAP = 6;
const EDGE = 12;
/** 展开的时长，和 --dur 一致 */
const OPEN_MS = 200;

/** 贴在封面哪一边：左右两边是从封面边上抽出来的，贴着封面那一侧不要圆角；列表视图在那一行的上面或下面 */
type Side = 'right' | 'left' | 'below' | 'above';

/**
 * 分镜 ②：外框从封面边上长出来——宽度从 0 长到 320、高度从封面高长到内容高，内容不缩放、被外框裁切着露出来。
 * 用 clip-path 裁，不用 scale；收起时倒放。减少动态效果时只淡入淡出
 */
function reveal(el: HTMLElement, side: Side, cover: number): Keyframe[] {
  if (reducedMotion()) return [{ opacity: 0 }, { opacity: 1 }];
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const rest = Math.max(0, h - cover);
  const round = ` round ${getComputedStyle(el).borderRadius}`;
  const from = { right: `0 ${w}px ${rest}px 0`, left: `0 0 ${rest}px ${w}px`, below: `0 0 ${h}px 0`, above: `${h}px 0 0 0` }[side];
  return [{ clipPath: `inset(${from}${round})` }, { clipPath: `inset(0 0 0 0${round})` }];
}

/**
 * 一本书的详情：贴在封面旁边的浮层（列表视图贴在那一行下面）。点封面上的「详情」、在封面上按回车，
 * 或者点一本不能勾选的书时打开——顺带回答「为什么点了没反应」。校验错误也列在这里
 */
export function BookDetail({
  b,
  phone,
  locked,
  on,
  can,
  path,
  shownPath,
  canReveal,
  leaving,
  onToggle,
  onRead,
  onClose,
}: {
  b: LibBook;
  phone: PhoneState | null;
  /** 正在推送，暂时不能勾选 */
  locked: boolean;
  on: boolean;
  can: boolean;
  /** 书目录的完整路径（复制用）和显示用的短路径（相对 books/） */
  path: string;
  shownPath: string;
  canReveal: boolean;
  leaving: boolean;
  onToggle(): void;
  /** 在 Dock 里读这本书，card 是详情框此刻的位置和圆角：阅读页从它长出来（分镜 ② → ①）。book.yaml 读不出来（没有章节）时不给 */
  onRead(card: { box: Box; radius: string }): void;
  onClose(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; side: Side; cover: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  // 贴着封面摆：右边放得下放右边，否则左边；列表视图的一行太宽，放在行的下面（或上面）。滚动、改窗口大小时跟着走
  useLayoutEffect(() => {
    const place = () => {
      const tile = document.querySelector<HTMLElement>(`.tile[data-id="${CSS.escape(b.id)}"]`);
      const el = ref.current;
      const scroller = tile?.closest('.body');
      if (!tile || !el || !scroller) return close.current();
      const row = tile.closest('.list') !== null;
      const a = (row ? tile : (tile.querySelector('.cover-wrap') ?? tile)).getBoundingClientRect();
      const view = scroller.getBoundingClientRect();
      // 封面滚出封面墙了，浮层不再悬在别的东西上面
      if (a.bottom < view.top || a.top > view.bottom) return close.current();
      const h = el.offsetHeight;
      const clampY = (y: number) => Math.max(EDGE, Math.min(y, window.innerHeight - h - EDGE));
      // 左右两边贴着封面，没有缝
      if (!row && a.right + WIDTH <= window.innerWidth - EDGE) return setPos({ left: a.right, top: clampY(a.top), side: 'right', cover: a.height });
      if (!row && a.left - WIDTH >= EDGE) return setPos({ left: a.left - WIDTH, top: clampY(a.top), side: 'left', cover: a.height });
      const below = a.bottom + GAP + h <= window.innerHeight - EDGE;
      const left = Math.max(EDGE, Math.min(row ? a.right - WIDTH : a.left, window.innerWidth - WIDTH - EDGE));
      setPos({ left, top: below ? a.bottom + GAP : Math.max(EDGE, a.top - GAP - h), side: below ? 'below' : 'above', cover: a.height });
    };
    place();
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [b.id, b.errors.length, b.warnings.length]);

  // 点浮层和这本书以外的地方、按 Esc 收起；点这本书自己由封面的点击处理（勾选或收起）
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      const tile = document.querySelector(`.tile[data-id="${CSS.escape(b.id)}"]`);
      if (!ref.current?.contains(t) && !tile?.contains(t)) close.current();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [b.id]);

  // 第一次摆好位置时展开；之后跟着滚动挪位置不再播
  const opened = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!pos || !el || opened.current) return;
    opened.current = true;
    el.animate(reveal(el, pos.side, pos.cover), { duration: OPEN_MS, easing: EASE_OUT });
  }, [pos]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!leaving || !el || !pos) return;
    el.animate(reveal(el, pos.side, pos.cover).reverse(), { duration: EXIT_MS, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' });
    // 只在开始收起时播一次
  }, [leaving]);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(id);
  }, [copied]);

  const online = phone?.status === 'online';
  const status = explain(b, phone, locked);
  const s = statusOf(b, phone);
  const missing = online ? (phone.audioMissing[b.id] ?? 0) : 0;
  const missingBytes = online ? (phone.audioMissingBytes[b.id] ?? 0) : 0;
  const notes = online ? (phone.notes[b.id] ?? 0) : 0;
  const zip = s === 'new' || s === 'update';
  const style: CSSProperties = pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden' };

  // 阴影画在外面一层（drop-shadow 跟着裁切后的形状走），展开途中不会被 clip-path 裁掉
  return createPortal(
    <div className="bd-float" style={style}>
    <div className={`book-detail ${pos?.side ?? ''}${leaving ? ' leaving' : ''}`} ref={ref} role="dialog" aria-label={`《${b.title}》的详情`}>
      <div className="bd-head">
        <div>
          <b>{b.title}</b>
          {b.subtitle && <span>{b.subtitle}</span>}
        </div>
        <button className="close" onClick={onClose} aria-label="关闭">
          <X size={14} />
        </button>
      </div>
      <p className="bd-status">
        <span className={`dot ${status.tone}`} />
        <b>{status.label}</b>
        {status.text}
      </p>
      {b.errors.length > 0 && (
        <ul className="bd-list danger">
          {b.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <dl>
        <dt>分类</dt>
        <dd>{b.category ?? b.group}</dd>
        <dt>内容</dt>
        <dd>
          {b.chapters} 章{b.bytes > 0 && ` · ${mb(b.bytes)}`}
        </dd>
        <dt>原声</dt>
        <dd>
          {b.audio > 0 ? (
            <>
              <AudioLines size={12} strokeWidth={2.4} /> 书库录了 {b.audio} 章
              {(s === 'update' || s === 'synced') && (missing ? `，手机缺 ${missing} 章` : '，手机上齐了')}
            </>
          ) : (
            <span className="dim">没有录</span>
          )}
        </dd>
        {notes > 0 && (
          <>
            <dt>笔记</dt>
            <dd>
              <Highlighter size={12} /> 手机上有 {notes} 条还没拉回书库
            </dd>
          </>
        )}
        <dt>改动</dt>
        <dd>{new Date(b.mtime).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</dd>
        {can && (
          <>
            <dt>会推送</dt>
            <dd>{[zip && `书 ${mb(b.bytes)}`, missing > 0 && `原声 ${missing} 章 ${mb(missingBytes)}`].filter(Boolean).join(' + ') || mb(pushBytes(b, phone))}</dd>
          </>
        )}
      </dl>
      {b.warnings.length > 0 && (
        <ul className="bd-list">
          {b.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <div className="bd-path">
        <span className="mono" title={path}>
          {shownPath}
        </span>
        <button
          title="复制路径"
          aria-label="复制路径"
          onClick={() => void navigator.clipboard.writeText(path).then(() => setCopied(true), () => setError('没能复制路径'))}
        >
          {copied ? <Check size={13} strokeWidth={2.6} /> : <Copy size={13} />}
        </button>
        {canReveal && (
          <button title="在 Finder 中显示" aria-label="在 Finder 中显示" onClick={() => void api.reveal(b.id).catch((e: Error) => setError(e.message))}>
            <FolderOpen size={13} />
          </button>
        )}
      </div>
      {error && <p className="bd-error">{error}</p>}
      {b.errors.length > 0 && <p className="bd-foot">修好后 Dock 会自动重新读取；也可以在仓库里运行 pnpm shelf-pack check 查看。</p>}
      {(can || b.chapters > 0) && (
        <div className="bd-actions">
          {b.chapters > 0 && (
            <button
              className="bd-action on"
              onClick={() => {
                const el = ref.current;
                if (!el) return;
                const card = { box: boxOf(el), radius: getComputedStyle(el).borderRadius };
                // 这张卡就是纸面的起点：交给替身接着长大，自己不再播收起
                el.style.visibility = 'hidden';
                onRead(card);
              }}
            >
              <BookOpen size={14} /> 阅读
            </button>
          )}
          {can && (
            <button className={`bd-action${on ? ' on' : ''}`} onClick={onToggle}>
              {on ? '取消勾选' : '勾选这本书'}
            </button>
          )}
        </div>
      )}
    </div>
    </div>,
    document.body,
  );
}
