import type { CSSProperties } from 'react';
import type { LibBook } from '../../shared/types';
import type { Filter, StatusFilter } from './Books';

const STATUS: [StatusFilter, string, string | null][] = [
  ['all', '全部', null],
  ['changed', '有变化', 'var(--warn)'],
  ['new', '新书', 'var(--accent)'],
  ['error', '校验未通过', 'var(--danger)'],
  ['phoneOnly', '仅手机有', 'var(--fg3)'],
];

/** 左侧栏：上面按状态筛，下面按分组筛；两者可以叠加 */
export function Sidebar({
  books,
  counts,
  loading,
  online,
  filter,
  onFilter,
}: {
  books: LibBook[];
  counts: Record<StatusFilter, number>;
  /** 书库还在读：数字先不写，分组先画几条占位 */
  loading: boolean;
  /** 手机没连上时，要和手机比对才知道的数量写「—」，不写 0 */
  online: boolean;
  filter: Filter;
  onFilter(f: Filter): void;
}) {
  const groups = [...new Map(books.map((b) => [b.group, books.filter((x) => x.group === b.group).length]))];
  return (
    <nav className="sidebar">
      <div className="label">状态</div>
      {STATUS.map(([key, label, color]) => (
        <button
          key={key}
          className={`item ${filter.status === key && filter.group === null ? 'on' : ''}`}
          onClick={() => onFilter({ ...filter, status: key, group: null })}
        >
          {color && <span className="dot" style={{ background: color }} />}
          <span className="name">{label}</span>
          {!loading && <span className="count">{online || key === 'all' || key === 'error' ? counts[key] : '—'}</span>}
        </button>
      ))}
      <div className="label gap">分组</div>
      {loading &&
        [72, 88, 64, 48, 80].map((w) => (
          <span key={w} className="placeholder">
            <i className="skeleton-line" style={{ '--w': `${w}px` } as CSSProperties} />
          </span>
        ))}
      {groups.map(([g, n]) => (
        <button key={g} className={`item ${filter.group === g ? 'on' : ''}`} onClick={() => onFilter({ ...filter, status: 'all', group: g })}>
          <span className="name">{g}</span>
          <span className="count">{n}</span>
        </button>
      ))}
    </nav>
  );
}
