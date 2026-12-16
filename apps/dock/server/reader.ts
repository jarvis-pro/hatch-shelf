import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { coverColor, firstHeading, isAllowedFile, isLibraryOnly, isSafeEntryPath } from '@shelf/spec';
import type { BookContent } from '../shared/types';
import { entryAt, entryOf } from './library';

/**
 * 在 Dock 里读书（README 第 5.2 节「在 Dock 里读书」）：网页用 iframe 装手机上同一份阅读器（@shelf/reader），
 * 正文、图片从这里按书目录取。阅读器由 `pnpm dock` 构建到 dist/reader.html
 */
const READER_FILE = path.resolve(import.meta.dirname, '../dist/reader.html');

/** 阅读器在手机上用 file:// 读图，CSP 只放了 file:；Dock 里图片从本服务取 */
const PHONE_IMG_SRC = 'img-src file: data: blob:';
const DOCK_IMG_SRC = "img-src 'self' data: blob:";

/**
 * 阅读器把消息发给 window.ReactNativeWebView；Dock 里没有这个对象，换成发给外层网页。
 * 必须在阅读器脚本之前定义：它一加载完就发 ready
 */
const BRIDGE_SHIM = `<script>window.ReactNativeWebView={postMessage:function(d){parent.postMessage({shelfReader:d},location.origin)}};</script>`;

/**
 * 只改版心：手机上正文铺满屏宽、顶上给 App 的悬浮顶栏留了 104px；电脑上收成一栏居中，顶栏在 iframe 外面。
 * 字体、配色、代码块、公式、图表都沿用阅读器自己的样式
 */
const DOCK_CSS = 'body{max-width:760px;margin:0 auto;padding:40px 40px 96px}';

export function readerHtml(): string {
  if (!existsSync(READER_FILE)) throw new Error('阅读器还没有构建：在仓库根目录运行 pnpm dock');
  const html = readFileSync(READER_FILE, 'utf8');
  // 阅读器的页面结构变了要第一时间知道，不要悄悄显示一个读不了图、收不到消息的页面
  if (!html.includes(PHONE_IMG_SRC) || !html.includes('</style>') || !html.includes('<script>')) {
    throw new Error('阅读器 HTML 的结构和 Dock 预期的不一样，检查 packages/reader/build.mjs');
  }
  return html
    .replace(PHONE_IMG_SRC, DOCK_IMG_SRC)
    .replace('</style>', `${DOCK_CSS}</style>`)
    .replace('<script>', `${BRIDGE_SHIM}<script>`);
}

/** 一本书的章节清单和「接着读」；只认最近一次扫描到的书 */
export function bookContent(id: string): BookContent | null {
  const e = entryOf(id);
  const m = e?.manifest;
  if (!e || !m) return null;
  const chapters = m.chapters.map((file) => {
    const f = path.join(e.dir, file);
    const markdown = existsSync(f) ? readFileSync(f, 'utf8') : '';
    // 和手机上建索引时一样取章标题（apps/mobile/src/library/index-books.ts）
    return { file, title: firstHeading(markdown) ?? file.replace(/\.md$/, '') };
  });
  const next = (m.next ?? []).map(({ id: nextId, book, reason }) => {
    const target = nextId ? entryOf(nextId) : book ? entryAt(book) : undefined;
    const info = target?.info;
    return {
      id: info?.id ?? nextId ?? book ?? '',
      title: info?.title ?? null,
      reason: reason ?? info?.subtitle ?? null,
      coverUrl: info?.cover ? `/api/cover?id=${encodeURIComponent(info.id)}&v=${Math.round(info.mtime)}` : null,
      color: coverColor(info?.category ?? null, info?.id ?? nextId ?? book ?? ''),
    };
  });
  return { id: m.id, title: m.title, subtitle: m.subtitle ?? null, chapters, next };
}

const TYPES: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/**
 * 书目录里的一个文件（章节 Markdown、assets/ 里的图）。规则和打包进书包的一样：
 * 只给扩展名白名单里的文件，不给原声和笔记，路径不能跳出书目录
 */
export function bookFile(id: string, rel: string): { type: string; body: Buffer } | null {
  const dir = entryOf(id)?.dir;
  if (!dir || !isSafeEntryPath(rel) || !isAllowedFile(rel) || isLibraryOnly(rel)) return null;
  const file = path.join(dir, rel);
  if (!file.startsWith(dir + path.sep) || !existsSync(file) || !statSync(file).isFile()) return null;
  return { type: TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', body: readFileSync(file) };
}
