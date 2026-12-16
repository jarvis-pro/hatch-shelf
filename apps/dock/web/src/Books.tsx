import { Check, Highlighter, AudioLines, Info, LayoutGrid, List, Search, Smartphone, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { pushable, statusOf, type Job, type JobItem, type LibBook, type PhoneState } from '../../shared/types';
import { coverUrl, mb, saved, shortPath } from './api';
import { BookDetail } from './BookDetail';
import { boxOf, COVER_RADIUS, type Box, type MorphOrigin } from './morph';
import { usePresence, useSmooth } from './motion';
import { TextCover } from './TextCover';

export type StatusFilter = 'all' | 'changed' | 'new' | 'error' | 'phoneOnly';

export interface Filter {
  status: StatusFilter;
  group: string | null;
  query: string;
}

type View = 'grid' | 'list';

/** 手机没连上时面板顶上那条提示说什么 */
type Offline = 'none' | 'waiting' | 'outdated' | 'unpaired';

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);

/**
 * 封面墙（或列表）：按分组排，每组右上角「全选」只选能推的书。
 * 点书直接进正文（Reader.tsx）；勾选推送点右下角的勾选圈、按空格，Shift + 点击从上一次勾的那本连选到这本。
 * 键盘：整面墙只占一个 Tab 位，方向键在书之间走，空格勾选，Shift 连选，回车看详情，⌘A 全选眼前能推的，/ 搜索，Esc 收起详情或清空勾选。
 * 勾不了的书（已同步、手机没连上、校验未通过）按空格或点勾选位置打开详情，说明原因；book.yaml 读不出来、没法读的书点了也打开详情
 */
export function Books({
  books,
  booksDir,
  canReveal,
  loading,
  phone,
  phoneName,
  job,
  filter,
  onQuery,
  selected,
  selectable,
  onToggle,
  onConnect,
  onRead,
}: {
  books: LibBook[];
  /** 书库 books 目录的完整路径，详情里显示和复制书的路径用 */
  booksDir: string;
  canReveal: boolean;
  /** 书库还在读（首次扫描约 2 秒）：画占位，不说「还没有书」 */
  loading: boolean;
  phone: PhoneState | null;
  phoneName: string | null;
  job: Job | null;
  filter: Filter;
  onQuery(q: string): void;
  selected: Set<string>;
  selectable(b: LibBook): boolean;
  onToggle(ids: string[], on: boolean): void;
  onConnect(): void;
  /** 在 Dock 里读这本书；from 是阅读页从哪儿长出来（这一格封面，或详情框） */
  onRead(id: string, from: MorphOrigin | null): void;
}) {
  const [view, setView] = useState<View>(() => (saved.get('view') === 'list' ? 'list' : 'grid'));
  const [detailId, setDetailId] = useState<string | null>(null);
  /** 方向键走到的那本书：整面墙里只有它能被 Tab 到 */
  const [focusId, setFocusId] = useState<string | null>(null);
  /** 上一次勾选的书，Shift 连选从它算起 */
  const anchor = useRef<string | null>(null);
  const wall = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const changeView = (v: View) => {
    setView(v);
    saved.set('view', v);
  };

  const online = phone?.status === 'online';
  const locked = job?.state === 'confirm' || job?.state === 'pushing';
  const q = filter.query.trim().toLowerCase();
  const shown = books.filter((b) => {
    if (filter.group && b.group !== filter.group) return false;
    if (q && !b.title.toLowerCase().includes(q) && !b.relPath.toLowerCase().includes(q)) return false;
    const s = statusOf(b, phone);
    switch (filter.status) {
      case 'changed':
        return s === 'update' || (s === 'synced' && pushable(b, phone));
      case 'new':
        return s === 'new';
      case 'error':
        return s === 'error';
      case 'phoneOnly':
        return false;
      default:
        return true;
    }
  });
  const groups = [...new Set(shown.map((b) => b.group))].map((g) => [g, shown.filter((b) => b.group === g)] as const);
  /** 眼前这些书从上到下、从左到右的顺序 */
  const order = groups.flatMap(([, list]) => list);
  const phoneOnly =
    filter.status === 'phoneOnly' && phone?.status === 'online'
      ? phone.books.filter((d) => !books.some((b) => b.id === d.id) && (!q || d.title.toLowerCase().includes(q)))
      : [];

  const title = filter.group ?? { all: '全部书', changed: '有变化', new: '新书', error: '校验未通过', phoneOnly: '仅手机有' }[filter.status];
  const count = filter.status === 'phoneOnly' ? phoneOnly.length : shown.length;
  /** 这个筛选要和手机比对过才有内容 */
  const needsPhone = !online && (filter.status === 'changed' || filter.status === 'new' || filter.status === 'phoneOnly');
  /** 已经勾了书：所有能勾的封面都亮出勾选圈 */
  const selecting = books.some((b) => selected.has(b.id) && selectable(b));
  const tabId = order.some((b) => b.id === focusId) ? focusId : (order[0]?.id ?? null);

  const offline: Offline | null = loading || online ? null : !phoneName ? 'none' : phone?.status === 'outdated' ? 'outdated' : phone?.status === 'unpaired' ? 'unpaired' : 'waiting';
  const notice = usePresence(offline);

  const detailBook = useMemo(() => books.find((b) => b.id === detailId) ?? null, [books, detailId]);
  const detail = usePresence(detailBook);

  /** 这本书的封面此刻在哪儿、是哪张图：阅读页从它长出来，封面飞去章节栏 */
  const coverOf = (id: string) => {
    const wrap = wall.current?.querySelector<HTMLElement>(`.tile[data-id="${CSS.escape(id)}"] .cover-wrap`);
    return wrap ? { box: boxOf(wrap), src: wrap.querySelector<HTMLImageElement>('img.cover')?.currentSrc || null } : null;
  };
  const read = (id: string, card?: { box: Box; radius: string }) => {
    const c = coverOf(id);
    const shell = card ?? (c && { box: c.box, radius: COVER_RADIUS });
    onRead(id, shell ? { shell: shell.box, radius: shell.radius, fill: card ? '--float' : '--cover-empty', cover: c?.box ?? null, src: c?.src ?? null } : null);
  };

  const selectAll = () => onToggle(order.filter(selectable).map((b) => b.id), true);

  /** 点勾选圈、按空格或 Shift + 点击：能勾就勾（按住 Shift 从上一次勾的那本连选到这本），不能勾就打开详情说明原因 */
  const press = (b: LibBook, shift: boolean) => {
    const from = shift && anchor.current !== b.id ? order.findIndex((x) => x.id === anchor.current) : -1;
    if (from >= 0) {
      // 连选的终点落在不能勾的书上也照样连选，只是跳过不能勾的
      const to = order.findIndex((x) => x.id === b.id);
      const ids = order.slice(Math.min(from, to), Math.max(from, to) + 1).filter(selectable).map((x) => x.id);
      onToggle(ids, true);
    } else if (selectable(b)) {
      onToggle([b.id], !selected.has(b.id));
    } else {
      return setDetailId((d) => (d === b.id ? null : b.id));
    }
    anchor.current = b.id;
  };

  /** 方向键：左右按顺序走；上下找上一排、下一排里横向最近的那本，跨分组也一样 */
  const move = (from: HTMLElement, key: string) => {
    const tiles = [...(wall.current?.querySelectorAll<HTMLElement>('.tile[data-id]') ?? [])];
    const i = tiles.indexOf(from);
    let to: HTMLElement | undefined;
    if (key === 'ArrowLeft') to = tiles[i - 1];
    else if (key === 'ArrowRight') to = tiles[i + 1];
    else if (key === 'Home') to = tiles[0];
    else if (key === 'End') to = tiles[tiles.length - 1];
    else {
      const r = from.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const rects = tiles.map((t) => [t, t.getBoundingClientRect()] as const);
      const side = rects.filter(([, t]) => (key === 'ArrowUp' ? t.bottom <= r.top + 1 : t.top >= r.bottom - 1));
      const rowTop = key === 'ArrowUp' ? Math.max(...side.map(([, t]) => t.top)) : Math.min(...side.map(([, t]) => t.top));
      to = side
        .filter(([, t]) => Math.abs(t.top - rowTop) < 4)
        .sort(([, a], [, b]) => Math.abs(a.left + a.width / 2 - cx) - Math.abs(b.left + b.width / 2 - cx))[0]?.[0];
    }
    if (!to) return;
    to.focus();
    // 详情开着的时候跟着走，像 Finder 的快速查看
    if (detailId) setDetailId(to.dataset.id ?? null);
  };

  const onWallKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const tile = e.target instanceof HTMLElement && e.target.matches('.tile[data-id]') ? e.target : null;
    const b = tile && order.find((x) => x.id === tile.dataset.id);
    if (!tile || !b || e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case ' ':
        e.preventDefault();
        return press(b, e.shiftKey);
      case 'Enter':
        e.preventDefault();
        return setDetailId((d) => (d === b.id ? null : b.id));
      case 'Escape':
        if (detailId) return setDetailId(null);
        return onToggle([...selected], false);
      case 'ArrowLeft':
      case 'ArrowRight':
      case 'ArrowUp':
      case 'ArrowDown':
      case 'Home':
      case 'End':
        e.preventDefault();
        return move(tile, e.key);
    }
  };

  // 不在输入框里、没有弹窗时：/ 跳到搜索，⌘A（Ctrl+A）全选眼前能推的书
  const keys = useRef({ selectAll });
  useEffect(() => {
    keys.current = { selectAll };
  });
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      // 弹窗开着、或者正在读书（封面墙藏在阅读视图后面）时不抢按键
      if (typing(e.target) || document.querySelector('[aria-modal="true"], .main.reader')) return;
      if (e.key === '/' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        search.current?.focus();
      } else if (e.key.toLowerCase() === 'a' && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
        e.preventDefault();
        keys.current.selectAll();
      }
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  // 搜索打字时分组会变但不重新挂载，标题是不是吸顶要重新看一遍
  useEffect(() => {
    if (wall.current) markStuck(wall.current);
  });

  const empty = q
    ? '没有书名匹配的书'
    : needsPhone
      ? '连上手机、比对过之后，这里才有内容'
      : { all: '这个书库里还没有书', changed: '书库和手机上的一样，没有要推的', new: '书库里的书手机上都有了', error: '所有书都通过了校验', phoneOnly: '手机上的书书库里都有' }[filter.status];

  return (
    <>
      <div className="toolbar">
        <b className="title">{title}</b>
        {!loading && !needsPhone && <span className="dim">{count} 本</span>}
        <div className="spacer" />
        {/* 白色滑块是 .seg::before，按 data-view 滑到对应的按钮下面 */}
        <div className="seg" data-view={view}>
          <button className={view === 'grid' ? 'on' : ''} onClick={() => changeView('grid')} title="封面墙" aria-pressed={view === 'grid'}>
            <LayoutGrid size={15} />
          </button>
          <button className={view === 'list' ? 'on' : ''} onClick={() => changeView('list')} title="列表" aria-pressed={view === 'list'}>
            <List size={15} />
          </button>
        </div>
        <label className="search">
          <Search size={14} />
          <input
            ref={search}
            value={filter.query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="搜索书名"
            onKeyDown={(e) => {
              // Esc 先清空再离开；↓ 走到第一本书
              if (e.key === 'Escape') {
                if (filter.query) onQuery('');
                else e.currentTarget.blur();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                wall.current?.querySelector<HTMLElement>('.tile[data-id]')?.focus();
              }
            }}
          />
          {filter.query ? (
            <button onClick={() => onQuery('')} aria-label="清除">
              <X size={13} />
            </button>
          ) : (
            <kbd>/</kbd>
          )}
        </label>
      </div>
      {notice.shown && (
        <div className={`notice${notice.leaving ? ' leaving' : ''}`}>
          <div>
            <p>
              {notice.shown === 'none' ? <Smartphone size={15} /> : <span className={`dot ${notice.shown === 'waiting' ? 'wait' : 'warn'}`} />}
              <span>
                {notice.shown === 'none' && '还没有连接手机。连上之后，这里会标出新书、有更新的书和手机缺的原声，勾选就能推送。'}
                {notice.shown === 'waiting' && `在 ${phoneName ?? '手机'} 上打开书架「+」→「从电脑接收」，这里就会标出新书、有更新的书和手机缺的原声。`}
                {notice.shown === 'outdated' && `${phoneName ?? '手机'} 上的书巢版本太旧，更新之后才能比对和推送。`}
                {notice.shown === 'unpaired' && '找到一台正在接收的手机，但它没有和这台电脑配对。在右上角断开后重新扫码。'}
              </span>
              {notice.shown === 'none' && (
                <button className="link" onClick={onConnect}>
                  连接手机
                </button>
              )}
            </p>
          </div>
        </div>
      )}
      {/* 换筛选、换视图时整块重新挂载：新内容淡入并回到顶上；搜索打字时不重挂，免得每个字都闪一下 */}
      <div
        className={`body${selecting ? ' selecting' : ''}`}
        key={`${filter.status}|${filter.group ?? ''}|${view}|${loading}`}
        ref={wall}
        onKeyDown={onWallKey}
        onScroll={(e) => markStuck(e.currentTarget)}
      >
        {loading ? (
          <Skeleton view={view} />
        ) : filter.status === 'phoneOnly' ? (
          count > 0 && (
            <section className="group">
              <p className="hint">这些书在手机上，但书库里没有（示例书、改名或删掉的书）。要删掉的话，在手机的「设置 → 书籍管理」里删。</p>
              <div className={view}>
                {phoneOnly.map((d) => (
                  <div key={d.id} className="tile">
                    <div className="cover-wrap">
                      <TextCover id={d.id} title={d.title} />
                      <span className="badge gray">
                        <i />
                        仅手机有
                      </span>
                    </div>
                    <div className="text">
                      <div className="name">
                        <b>{d.title}</b>
                      </div>
                      <span>书库里没有</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )
        ) : (
          groups.map(([g, list]) => {
            const ids = list.filter(selectable).map((b) => b.id);
            const all = ids.length > 0 && ids.every((id) => selected.has(id));
            return (
              <section key={g} className="group">
                <div className="group-head">
                  <b>{g}</b>
                  <span className="dim">{list.length} 本</span>
                  <div className="spacer" />
                  {ids.length > 0 && (
                    <button className="link" onClick={() => onToggle(ids, !all)}>
                      {all ? '取消全选' : '全选'}
                    </button>
                  )}
                </div>
                <div className={view}>
                  {list.map((b) => (
                    <Tile
                      key={b.id}
                      b={b}
                      phone={phone}
                      item={job?.items.find((i) => i.id === b.id) ?? null}
                      jobState={job?.state ?? null}
                      on={selected.has(b.id) && selectable(b)}
                      can={selectable(b)}
                      tabbable={b.id === tabId}
                      detailOpen={b.id === detailId}
                      onPress={(shift) => press(b, shift)}
                      onOpen={() => (b.chapters > 0 ? read(b.id) : setDetailId((d) => (d === b.id ? null : b.id)))}
                      onInfo={() => setDetailId((d) => (d === b.id ? null : b.id))}
                      onFocus={() => setFocusId(b.id)}
                    />
                  ))}
                </div>
              </section>
            );
          })
        )}
        {count === 0 && !loading && <p className="empty">{empty}</p>}
      </div>
      {detail.shown && (
        <BookDetail
          key={detail.shown.id}
          b={detail.shown}
          phone={phone}
          locked={locked}
          on={selected.has(detail.shown.id) && selectable(detail.shown)}
          can={selectable(detail.shown)}
          path={`${booksDir}/${detail.shown.relPath}`}
          shownPath={detail.shown.relPath}
          canReveal={canReveal}
          leaving={detail.leaving}
          onToggle={() => {
            const b = detail.shown;
            if (b) press(b, false);
          }}
          onRead={(card) => {
            const b = detail.shown;
            setDetailId(null);
            if (b) read(b.id, card);
          }}
          onClose={() => setDetailId(null)}
        />
      )}
    </>
  );
}

/**
 * 一本书，点了直接进正文。封面上只放要处理的事：左上角状态（新书 / 有更新 / 校验未通过），左下角手机上的新笔记，
 * 右下角勾选圈（悬停、聚焦或已经开始勾选时才出现），右上角悬停时的「详情」；推送时封面底部显示进度。
 * 有没有原声写在书名后面，不占封面
 */
function Tile({
  b,
  phone,
  item,
  jobState,
  on,
  can,
  tabbable,
  detailOpen,
  onPress,
  onOpen,
  onInfo,
  onFocus,
}: {
  b: LibBook;
  phone: PhoneState | null;
  item: JobItem | null;
  jobState: Job['state'] | null;
  on: boolean;
  can: boolean;
  /** 整面墙里只有一本书能被 Tab 到，其余靠方向键 */
  tabbable: boolean;
  detailOpen: boolean;
  /** 勾选（勾选圈、Shift + 点击） */
  onPress(shift: boolean): void;
  /** 点书：进正文 */
  onOpen(): void;
  onInfo(): void;
  onFocus(): void;
}) {
  const s = statusOf(b, phone);
  const online = phone?.status === 'online';
  const audioMissing = online ? (phone.audioMissing[b.id] ?? 0) : 0;
  const notes = online ? (phone.notes[b.id] ?? 0) : 0;
  const pushing = item && (jobState === 'confirm' || jobState === 'pushing' || item.state === 'done' || item.state === 'failed');

  let badge: [string, string] | null =
    s === 'error' ? ['danger', '校验未通过'] : s === 'new' ? ['accent', '新书'] : s === 'update' ? ['warn', '有更新'] : null;
  let sub: [string, string] =
    s === 'error'
      ? ['danger', `${b.errors.length} 个错误`]
      : s === 'new'
        ? ['', '手机上还没有']
        : s === 'update'
          ? ['', '内容有更新']
          : audioMissing
            ? ['warn', `手机缺 ${audioMissing} 章原声`]
            : s === 'synced'
              ? ['', `${b.chapters} 章 · 已同步`]
              : ['', `${b.chapters} 章`];
  if (pushing && item) {
    if (item.state === 'done') {
      badge = ['ok', '已推送'];
      sub = ['', item.kind === 'audio' ? `补了 ${item.audio?.total ?? ''} 章原声` : '刚刚'];
    } else if (item.state === 'failed') sub = ['danger', item.error ?? '推送失败'];
    else if (item.state === 'queued') sub = ['', jobState === 'confirm' ? '等手机确认' : '等前面的推完'];
    else sub = ['accent', item.audio ? '正在推送原声' : '正在推送'];
  }

  return (
    <div
      className={`tile ${s === 'error' ? 'disabled' : ''} ${can ? 'pickable' : ''} ${detailOpen ? 'detail-open' : ''}`}
      data-id={b.id}
      role="checkbox"
      aria-checked={on}
      aria-disabled={!can}
      aria-label={`${b.title}，${sub[1]}`}
      tabIndex={tabbable ? 0 : -1}
      onClick={(e) => (e.shiftKey ? onPress(true) : onOpen())}
      onFocus={onFocus}
    >
      <div className={`cover-wrap ${on || (pushing && item?.state !== 'done') ? 'selected' : ''} ${pushing ? 'locked' : ''}`}>
        {b.cover ? (
          <CoverImg src={coverUrl(b.id, b.mtime)} />
        ) : (
          <TextCover id={b.id} title={b.title} subtitle={b.subtitle} category={b.category} />
        )}
        {badge && (
          <span className={`badge ${badge[0]}`}>
            {badge[0] === 'ok' ? <Check size={11} strokeWidth={3} /> : <i />}
            {badge[1]}
          </span>
        )}
        {notes > 0 && !(pushing && item?.state === 'uploading') && (
          <span className="notes" title="手机上有书库里还没有的笔记，点「拉取笔记」写回书库">
            <Highlighter size={11} />+{notes} 条笔记
          </span>
        )}
        {item?.state === 'uploading' && <UploadProgress item={item} />}
        {/* 勾一直在，靠 .on 弹出来，勾选和取消都有过程 */}
        {can && !pushing && (
          <button
            className={`check ${on ? 'on' : ''}`}
            tabIndex={-1}
            title={on ? '取消勾选（空格）' : '勾选（空格）'}
            aria-label={on ? '取消勾选' : '勾选'}
            onClick={(e) => {
              e.stopPropagation();
              onPress(e.shiftKey);
            }}
          >
            <Check size={13} strokeWidth={3} />
          </button>
        )}
      </div>
      {/* 不放进 .cover-wrap：列表视图里它要排到这一行的最右边 */}
      <button
        className="info"
        tabIndex={-1}
        title="详情（回车）"
        aria-label="详情"
        onClick={(e) => {
          e.stopPropagation();
          onInfo();
        }}
      >
        <Info size={14} />
      </button>
      <div className="text">
        <div className="name">
          <b title={b.relPath}>{b.title}</b>
          {b.audio > 0 && (
            <i className="audio-mark" title={`书库里录好了 ${b.audio} 章原声`}>
              <AudioLines size={13} strokeWidth={2.4} aria-label="有原声" />
            </i>
          )}
        </div>
        <span className={sub[0]}>{sub[1]}</span>
      </div>
    </div>
  );
}

/** 这次打开页面后已经显示过的封面：换筛选重新挂载时直接显示，不再淡入一遍 */
/**
 * 给吸在顶上的分组标题加 .stuck（毛玻璃底和发丝线）：分组的顶已经滚出去、标题被留在顶上才算。
 * 直接改 DOM 的 class，不走 state，滚动时不重新渲染封面墙；5 是标题上面 6px 的内边距减去 1px 的余量
 */
function markStuck(body: HTMLElement) {
  const top = body.getBoundingClientRect().top;
  for (const head of body.querySelectorAll('.group-head')) {
    const group = head.parentElement?.getBoundingClientRect();
    head.classList.toggle('stuck', !!group && group.top < top + 5 && group.bottom > top);
  }
}

const shownCovers = new Set<string>();

/** 图片封面：加载出来之前是 .cover-wrap 的底色，加载完淡入 */
function CoverImg({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(() => shownCovers.has(src));
  const done = () => {
    shownCovers.add(src);
    setLoaded(true);
  };
  return <img className={`cover${loaded ? ' in' : ''}`} src={src} alt="" loading="lazy" onLoad={done} onError={done} />;
}

/** 封面底部的上传进度：两次轮询之间匀速走，百分比和进度条一起动 */
function UploadProgress({ item }: { item: JobItem }) {
  const ratio = useSmooth(item.bytes ? item.sent / item.bytes : 0);
  return (
    <div className="progress">
      <div className="row">
        <span>{item.audio ? `原声 第 ${item.audio.index} / ${item.audio.total} 章` : mb(item.bytes)}</span>
        <span className="dim">{Math.round(ratio * 100)}%</span>
      </div>
      <div className="track">
        <div style={{ width: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}

/** 书库还在读时的占位：和封面墙同样的格子，一道微光扫过 */
function Skeleton({ view }: { view: View }) {
  const line = (w: string) => <i className="skeleton-line" style={{ '--w': w } as CSSProperties} />;
  return (
    <section className="group skeleton" aria-busy="true" aria-label="正在读取书库">
      <div className="group-head">{line('96px')}</div>
      <div className={view}>
        {Array.from({ length: 12 }, (_, i) => (
          <div key={i} className="tile">
            <div className="cover-wrap skeleton-cover" />
            <div className="text">
              {line('70%')}
              {line('40%')}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
