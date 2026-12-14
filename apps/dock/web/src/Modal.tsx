import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * 弹窗的外壳：遮罩和面板一起淡入，关闭时由调用方用 usePresence 多留一会儿、传 leaving 进来播退场。
 * 点遮罩或按 Esc 关闭；打开时焦点移进面板，关闭后还给原来的元素。
 * 挂到 body 上：.panel 有 backdrop-filter，fixed 的遮罩放在里面只会盖住面板，盖不住整页
 */
export function Modal({
  title,
  className,
  leaving,
  onClose,
  children,
}: {
  title: ReactNode;
  className: string;
  leaving: boolean;
  onClose(): void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  return createPortal(
    <div className={`modal-veil${leaving ? ' leaving' : ''}`} onClick={onClose}>
      <div className={`modal ${className}`} ref={panel} role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <b>{title}</b>
          <button className="close" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
