import { describe, expect, it } from 'vitest';
import { explain, pushable, pushBytes, statusOf, type LibBook, type PhoneState } from './types';

const book = (over: Partial<LibBook> = {}): LibBook => ({
  id: 'b1',
  title: '书',
  subtitle: null,
  category: '分组',
  relPath: '分组/书',
  group: '分组',
  chapters: 3,
  mtime: 0,
  errors: [],
  warnings: [],
  hash: 'h1',
  bytes: 100,
  cover: true,
  audio: 0,
  ...over,
});

const online = (over: Partial<Extract<PhoneState, { status: 'online' }>> = {}): PhoneState => ({
  status: 'online',
  addr: '127.0.0.1',
  device: 'iPhone',
  books: [],
  audioMissing: {},
  audioMissingBytes: {},
  notes: {},
  ...over,
});

describe('书的状态', () => {
  it('校验没过的书不能推', () => {
    const b = book({ errors: ['x'], hash: null });
    expect(statusOf(b, online())).toBe('error');
    expect(pushable(b, online())).toBe(false);
  });

  it('手机没连上时不知道状态', () => {
    expect(statusOf(book(), null)).toBe('unknown');
    expect(statusOf(book(), { status: 'offline' })).toBe('unknown');
    expect(pushable(book(), null)).toBe(false);
  });

  it('按内容指纹比对：没有、不同、相同', () => {
    expect(statusOf(book(), online())).toBe('new');
    expect(statusOf(book(), online({ books: [{ id: 'b1', title: '书', updated: null, hash: 'h0' }] }))).toBe('update');
    // 早期导入的书没有指纹，当作有更新
    expect(statusOf(book(), online({ books: [{ id: 'b1', title: '书', updated: null, hash: null }] }))).toBe('update');
    const synced = online({ books: [{ id: 'b1', title: '书', updated: null, hash: 'h1' }] });
    expect(statusOf(book(), synced)).toBe('synced');
    expect(pushable(book(), synced)).toBe(false);
  });

  it('书一样但原声没补齐时仍然可以推', () => {
    const phone = online({ books: [{ id: 'b1', title: '书', updated: null, hash: 'h1' }], audioMissing: { b1: 2 } });
    expect(statusOf(book({ audio: 3 }), phone)).toBe('synced');
    expect(pushable(book({ audio: 3 }), phone)).toBe(true);
  });

  it('推送大小：书的包加上手机缺的原声，只补原声的书不算包', () => {
    const audio = { audioMissing: { b1: 2 }, audioMissingBytes: { b1: 5000 } };
    expect(pushBytes(book(), online(audio))).toBe(5100);
    const synced = online({ books: [{ id: 'b1', title: '书', updated: null, hash: 'h1' }], ...audio });
    expect(pushBytes(book(), synced)).toBe(5000);
    expect(pushBytes(book(), online())).toBe(100);
  });
});

describe('详情里的状态说明', () => {
  const synced = online({ books: [{ id: 'b1', title: '书', updated: null, hash: 'h1' }] });

  it('不能勾选的书说得出原因', () => {
    expect(explain(book({ errors: ['x'], hash: null }), synced, false).label).toBe('校验未通过');
    expect(explain(book(), { status: 'offline' }, false).label).toBe('还没和手机比对');
    expect(explain(book(), null, false).label).toBe('还没和手机比对');
    expect(explain(book(), synced, false).label).toBe('已同步');
  });

  it('能勾选的书说明要推什么', () => {
    expect(explain(book(), online(), false).label).toBe('新书');
    expect(explain(book({ hash: 'h2' }), synced, false).label).toBe('有更新');
    const audio = explain(book({ audio: 5 }), { ...synced, audioMissing: { b1: 2 } } as PhoneState, false);
    expect(audio.label).toBe('缺原声');
    expect(audio.text).toContain('2 章');
  });

  it('推送中的书暂时不能勾，但校验错误和没连上手机优先说', () => {
    expect(explain(book(), online(), true).label).toBe('正在推送');
    expect(explain(book({ errors: ['x'], hash: null }), online(), true).label).toBe('校验未通过');
    expect(explain(book(), { status: 'offline' }, true).label).toBe('还没和手机比对');
  });
});
