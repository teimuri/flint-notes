import { X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { closeDialog } from '../ui';

export function Dialog({ title, children, className = '', hideTitle }: { title: string; children: ReactNode; className?: string; hideTitle?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    return () => { if (before?.isConnected) before.focus({ preventScroll: true }); };
  }, []);
  return (
    <dialog ref={ref} className={`dialog ${className}`} aria-label={title} onCancel={(e) => { e.preventDefault(); closeDialog(); }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) closeDialog(); }}>
      <div className="dialog-body">
        {!hideTitle && (
          <header className="dialog-head">
            <h2>{title}</h2>
            <button className="icon-button" onClick={closeDialog} aria-label="Close"><X size={18} /></button>
          </header>
        )}
        {children}
      </div>
    </dialog>
  );
}
