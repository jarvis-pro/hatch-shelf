/** 服务端和网页共用的类型与状态判断；不依赖 Node */
import type { DeviceBook, SessionItem } from '@shelf/spec';
import type { NextRead } from '../../mobile/src/reader/bridge';

/** 列表里的一本书 */
export interface LibBook {
  /** book.yaml 里的 id；读不出来时用目录名，这时 errors 不为空 */
  id: string;
  title: string;
  subtitle: string | null;
  /** book.yaml 的 category；没有封面时文字封面按它取色、显示系列名 */
  category: string | null;
  /** 相对 books/ 的路径 */
  relPath: string;
  /** category 的第一段，书架和 Dock 都按它分组 */
  group: string;
  chapters: number;
  /** 书目录里最近一次改动的时间 */
  mtime: number;
  errors: string[];
  warnings: string[];
  /** 打包后用 App 同一套导入逻辑算出的内容指纹；有错误时为 null */
  hash: string | null;
  bytes: number;
  cover: boolean;
  /** 本地录好的原声章数 */
  audio: number;
}

export interface LibraryResponse {
  booksDir: string;
  books: LibBook[];
}

export type PhoneState =
  | {
      status: 'online';
      addr: string;
      device: string;
      books: DeviceBook[];
      /** 有原声的书在手机上还缺几章（不在手机上的书算全部） */
      audioMissing: Record<string, number>;
      /** 这些缺的原声章节加起来的大小（mp3 文件） */
      audioMissingBytes: Record<string, number>;
      /** 手机上有、且和书库里 notes.md 不一样的笔记：高亮条数 */
      notes: Record<string, number>;
    }
  | { status: 'unpaired' | 'outdated'; addr: string }
  | { status: 'offline' };

export type BookStatus = 'error' | 'unknown' | 'new' | 'update' | 'synced';

export function statusOf(b: LibBook, phone: PhoneState | null): BookStatus {
  if (b.errors.length) return 'error';
  if (phone?.status !== 'online') return 'unknown';
  const d = phone.books.find((x) => x.id === b.id);
  if (!d) return 'new';
  return d.hash && d.hash === b.hash ? 'synced' : 'update';
}

/** 这本书有没有东西要推：新书、有更新，或原声没补齐 */
export function pushable(b: LibBook, phone: PhoneState | null): boolean {
  const s = statusOf(b, phone);
  return s === 'new' || s === 'update' || (s === 'synced' && phone?.status === 'online' && (phone.audioMissing[b.id] ?? 0) > 0);
}

/**
 * 这本书现在是什么状态、为什么能或不能勾选：详情里的那一句话。
 * locked 表示正在推送，这时所有书都暂时不能勾
 */
export function explain(b: LibBook, phone: PhoneState | null, locked: boolean): { tone: 'danger' | 'idle' | 'wait' | 'accent' | 'warn' | 'ok'; label: string; text: string } {
  const s = statusOf(b, phone);
  const missing = phone?.status === 'online' ? (phone.audioMissing[b.id] ?? 0) : 0;
  if (s === 'error') return { tone: 'danger', label: '校验未通过', text: '修好下面的问题之前不能推送' };
  if (s === 'unknown') return { tone: 'idle', label: '还没和手机比对', text: '手机没连上，不知道手机上有没有这本书' };
  if (locked) return { tone: 'wait', label: '正在推送', text: '这次推送结束后才能再勾选' };
  if (s === 'new') return { tone: 'accent', label: '新书', text: '手机上还没有' };
  if (s === 'update') return { tone: 'warn', label: '有更新', text: '书库里的内容和手机上的不一样' };
  if (missing) return { tone: 'warn', label: '缺原声', text: `书已同步，手机还缺 ${missing} 章原声` };
  return { tone: 'ok', label: '已同步', text: '和手机上的一致，没有要推的' };
}

/** 推这本书实际要传多少字节：新书和有更新的传书的包，再加上手机缺的原声；只补原声的书不再传包 */
export function pushBytes(b: LibBook, phone: PhoneState | null): number {
  const s = statusOf(b, phone);
  const zip = s === 'new' || s === 'update' ? b.bytes : 0;
  const audio = phone?.status === 'online' ? (phone.audioMissingBytes[b.id] ?? 0) : 0;
  return zip + audio;
}

/** 一次推送的进度（服务端维护，网页轮询） */
export interface JobItem extends SessionItem {
  state: 'queued' | 'uploading' | 'done' | 'failed';
  /** 这本书要传的字节数（书 + 原声） */
  bytes: number;
  sent: number;
  /** 正在传原声时是第几章 / 共几章 */
  audio?: { index: number; total: number };
  error?: string;
}

export interface Job {
  state: 'confirm' | 'pushing' | 'done' | 'rejected' | 'failed' | 'stopped';
  items: JobItem[];
  error?: string;
}

/** 阅读视图打开一本书时要的东西：章节清单和最后一章末尾的「接着读」（README 第 5.2 节「在 Dock 里读书」） */
export interface BookContent {
  id: string;
  title: string;
  subtitle: string | null;
  /** 章节文件名和标题（第一个 H1，没有时用文件名），顺序同 book.yaml */
  chapters: { file: string; title: string }[];
  /** book.yaml 的 next：书库里按路径写，这里换成书库里那本书的 id；书库里找不到的那本 title 为 null */
  next: NextRead[];
}
