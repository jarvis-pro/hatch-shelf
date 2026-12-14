import { Archive, Download, LoaderCircle, Send, Smartphone, Square, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { pushBytes, type Job, type LibBook, type PhoneState } from '../../shared/types';
import { mb } from './api';
import { useMorphWidth, usePresence, useSmooth } from './motion';

/**
 * 底部深色浮条：平时放「拉取笔记」「备份阅读数据」和推送；
 * 推送请求发出后等手机确认，确认后显示总进度和「停止」。结束后的结果用 Toast 显示，浮条直接回到平时的样子。
 * 三种样子之间宽度平滑变形、内容淡入；手机不在线时整条降下去（外壳 Bar 负责）。
 */
export function FloatBar({
  phone,
  job,
  chosen,
  busy,
  onClear,
  onPush,
  onStop,
  onNotes,
  onBackup,
}: {
  phone: PhoneState | null;
  job: Job | null;
  chosen: LibBook[];
  busy: 'notes' | 'backup' | null;
  /** 取消全部勾选 */
  onClear(): void;
  onPush(): void;
  onStop(): void;
  onNotes(): void;
  onBackup(): void;
}) {
  const online = phone?.status === 'online';
  const device = online ? phone.device : '手机';

  if (job?.state === 'confirm') {
    const bytes = job.items.reduce((n, i) => n + i.bytes, 0);
    return (
      <Bar form="confirm">
        <span className="ic">
          <Smartphone size={17} />
        </span>
        <div className="stack">
          <b>等待 {device} 确认…</b>
          <span className="dim">
            {job.items.length} 本 · 约 {mb(bytes)} · 在手机上点「开始接收」后开始传输
          </span>
        </div>
        <button className="ghost" onClick={onStop}>
          取消
        </button>
      </Bar>
    );
  }

  if (job?.state === 'pushing') {
    const index = Math.min(job.items.length, job.items.filter((i) => i.state === 'done' || i.state === 'failed').length + 1);
    const current = job.items.find((i) => i.state === 'uploading');
    return (
      <Bar form="pushing">
        <span className="ic">
          <LoaderCircle size={17} className="spin" />
        </span>
        <TotalProgress job={job}>
          正在推送 {index} / {job.items.length}
          {current ? ` · ${current.title}${current.audio ? ' 的原声' : ''}` : ''}
        </TotalProgress>
        <button className="stop" onClick={onStop}>
          <Square size={12} fill="currentColor" />
          停止
        </button>
      </Bar>
    );
  }

  if (!online) return <Bar form={null} />;

  const bytes = chosen.reduce((n, b) => n + pushBytes(b, phone), 0);
  const noteBooks = Object.keys(phone.notes).length;
  return (
    <Bar form="idle">
      {chosen.length ? (
        <>
          <b>已选 {chosen.length} 本</b>
          <span className="dim extra">约 {mb(bytes)}</span>
          <button className="clear" onClick={onClear} title="取消全部勾选" aria-label="取消全部勾选">
            <X size={13} />
          </button>
        </>
      ) : (
        <span className="dim">点封面勾选要推送的书</span>
      )}
      <span className="divider" />
      {/* 面板窄的时候 .label 和 .extra 收起来（styles.css「窄窗口」），所以文字都包一层 */}
      <button
        className="ghost icon"
        onClick={onNotes}
        disabled={busy !== null}
        title={`拉取笔记：把手机上的笔记写回书库各书目录的 notes.md${noteBooks ? `（${noteBooks} 本有新笔记）` : ''}`}
      >
        {busy === 'notes' ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
        <span className="label">拉取笔记{noteBooks ? `（${noteBooks} 本有新笔记）` : ''}</span>
      </button>
      <button className="ghost icon" onClick={onBackup} disabled={busy !== null} title="备份阅读数据：下载手机上的阅读进度、高亮与笔记">
        {busy === 'backup' ? <LoaderCircle size={14} className="spin" /> : <Archive size={14} />}
        <span className="label">备份阅读数据</span>
      </button>
      <button className="primary" onClick={onPush} disabled={chosen.length === 0}>
        <Send size={14} />
        <span>
          {chosen.length ? `推送 ${chosen.length} 本` : '推送'}
          <span className="extra">到手机</span>
        </span>
      </button>
    </Bar>
  );
}

/** 推送中的总进度：字节数和进度条在两次轮询之间匀速走 */
function TotalProgress({ job, children }: { job: Job; children: ReactNode }) {
  const total = job.items.reduce((n, i) => n + i.bytes, 0);
  const sent = useSmooth(job.items.reduce((n, i) => n + i.sent, 0));
  return (
    <div className="stack wide">
      <div className="row">
        <b>{children}</b>
        <span className="dim">
          {mb(sent)} / {mb(total)}
        </span>
      </div>
      <div className="track">
        <div style={{ width: `${total ? (sent / total) * 100 : 0}%` }} />
      </div>
    </div>
  );
}

/**
 * 浮条的外壳。form 是现在的样子，null 表示不该显示：这时最后的内容再留一会儿，整条降下去。
 * 换样子时宽度从旧的过渡到新的，内容按 form 重新挂载、淡入
 */
function Bar({ form, children }: { form: 'confirm' | 'pushing' | 'idle' | null; children?: ReactNode }) {
  const content = usePresence(form === null ? null : (children ?? null));
  const shownForm = usePresence(form);
  const bar = useMorphWidth<HTMLDivElement>();
  if (content.shown === null) return null;
  return (
    <div className={`float${content.leaving ? ' leaving' : ''}`}>
      <div className="bar" ref={bar} inert={content.leaving}>
        <div className="bar-content" key={shownForm.shown}>
          {content.shown}
        </div>
      </div>
    </div>
  );
}
