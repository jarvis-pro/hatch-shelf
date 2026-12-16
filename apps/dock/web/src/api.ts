import type { BookContent, Job, LibraryResponse, PhoneState } from '../../shared/types';

/** 浏览器里记住的东西：书库路径、配对密钥、手机地址都只在 localStorage，服务端不落盘 */
const KEYS = { library: 'dock.library', pairKey: 'dock.pairKey', phone: 'dock.phone', phoneName: 'dock.phoneName', view: 'dock.view', readerFont: 'dock.readerFont' } as const;

export const saved = {
  get(k: keyof typeof KEYS): string | null {
    try {
      return localStorage.getItem(KEYS[k]);
    } catch {
      return null;
    }
  },
  set(k: keyof typeof KEYS, v: string | null) {
    try {
      if (v === null) localStorage.removeItem(KEYS[k]);
      else localStorage.setItem(KEYS[k], v);
    } catch {
      /* 隐私模式下存不了就算了 */
    }
  },
};

/** 配对密钥：16 字节随机数，base64url */
export function newPairKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' };
  for (const [name, k] of [
    ['X-Library', 'library'],
    ['X-Pair-Key', 'pairKey'],
    ['X-Phone', 'phone'],
  ] as const) {
    const v = saved.get(k);
    if (v) h[name] = encodeURIComponent(v);
  }
  return h;
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body), signal });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `请求失败（${res.status}）`);
  return data;
}

export interface DockInfo {
  name: string;
  scheme: string;
  subnets: string[];
  home: string;
  /** 能不能弹系统的选择文件夹对话框、在 Finder 中显示书的目录（只有 macOS） */
  canPick: boolean;
}

export const api = {
  info: () => call<DockInfo>('GET', '/api/info'),
  /** 弹出系统的选择文件夹对话框；取消时 path 为 null */
  pickFolder: (from: string | null) => call<{ path: string | null }>('POST', '/api/pick-folder', { from }),
  check: (lib: string) =>
    call<{ ok: true; booksDir: string; books: number; groups: number } | { ok: false; error: string }>('GET', `/api/check?lib=${encodeURIComponent(lib)}`),
  library: () => call<LibraryResponse>('GET', '/api/library'),
  phone: () => call<PhoneState>('GET', '/api/phone'),
  /** 挂着等手机结束接收（最长约 25 秒），见 README 第 5.2 节 */
  watch: (signal: AbortSignal) => call<{ receiving: boolean }>('GET', '/api/phone/watch', undefined, signal),
  push: (ids: string[]) => call<Job>('POST', '/api/push', { ids }),
  job: () => call<Job | null>('GET', '/api/job'),
  stop: () => call<unknown>('POST', '/api/job/stop', {}),
  /** 断开连接：手机结束接收模式 */
  disconnect: () => call<unknown>('POST', '/api/disconnect', {}),
  /** 在 Finder 中显示这本书的目录 */
  reveal: (id: string) => call<unknown>('POST', '/api/reveal', { id }),
  notes: () => call<{ written: number; count: number; total: number }>('POST', '/api/notes', {}),
  backup: () => call<{ exportedAt: number; progress: unknown[]; highlights: unknown[] }>('POST', '/api/backup', {}),
  /** 阅读视图：一本书的章节清单和「接着读」 */
  book: (id: string) => call<BookContent>('GET', `/api/book?id=${encodeURIComponent(id)}`),
  /** 一章的 Markdown 原文 */
  chapter: async (id: string, file: string) => {
    const res = await fetch(bookFileUrl(id, file));
    if (!res.ok) throw new Error(`读不到 ${file}（${res.status}）`);
    return res.text();
  },
};

/** 书目录里的文件；阅读器按 `bookFileUrl(id, '')` 这个前缀解析章节里的相对图片路径 */
export const bookFileUrl = (id: string, file: string) => `${location.origin}/api/book-file/${encodeURIComponent(id)}/${encodeURIComponent(file)}`;

export const coverUrl = (id: string, mtime: number) => `/api/cover?id=${encodeURIComponent(id)}&v=${Math.round(mtime)}`;
export const qrUrl = (text: string) => `/api/qr?text=${encodeURIComponent(text)}`;

/** 显示路径时把家目录写成 ~ */
export const shortPath = (p: string, home: string | undefined) => (home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p);

export const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
