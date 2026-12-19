import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { baseName } from '../utils';

interface BatchSplitButtonProps {
  batchActive: boolean;
  batchCount: number;
  actionLabel: string;
  currentVideoPath: string;
  grad?: boolean;
  disabled?: boolean;
  style?: React.CSSProperties;
  onRunAll: () => void;
  onRunCurrent: () => void;
  children: React.ReactNode;
}

export const BatchSplitButton: React.FC<BatchSplitButtonProps> = ({
  batchActive,
  batchCount,
  actionLabel,
  currentVideoPath,
  grad = false,
  disabled = false,
  style,
  onRunAll,
  onRunCurrent,
  children,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    const onScrollOrResize = () => setMenuOpen(false);
    window.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [menuOpen]);

  if (!batchActive || batchCount <= 0) {
    return <>{children}</>;
  }

  const toggleMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) {
      const menuW = 236;
      const left = Math.max(8, Math.min(rect.right - menuW, window.innerWidth - menuW - 8));
      const top = rect.bottom + 6 + 110 > window.innerHeight ? rect.top - 108 : rect.bottom + 6;
      setMenuPos({ left, top: Math.max(8, top) });
    }
    setMenuOpen(true);
  };

  return (
    <div ref={wrapRef} className="batch-split-wrap" style={style}>
      {children}
      <button
        type="button"
        className={`batch-split-caret${grad ? ' batch-split-caret--grad' : ''}`}
        disabled={disabled}
        title={`Chọn phạm vi: ${actionLabel}`}
        aria-label={`Chọn phạm vi ${actionLabel}`}
        onClick={toggleMenu}
      >
        <span className="material-symbols-rounded">arrow_drop_down</span>
      </button>

      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            id="batch-split-menu"
            style={{ left: menuPos.left, top: menuPos.top }}
          >
            <button
              type="button"
              className="batch-split-item all"
              onClick={() => {
                setMenuOpen(false);
                onRunAll();
              }}
            >
              <span className="material-symbols-rounded bsi-icon">stacks</span>
              <span className="bsi-body">
                <span className="bsi-title">
                  {actionLabel} tất cả ({batchCount})
                </span>
                <span className="bsi-sub">{batchCount} video trong batch</span>
              </span>
            </button>
            <button
              type="button"
              className="batch-split-item current"
              onClick={() => {
                setMenuOpen(false);
                onRunCurrent();
              }}
            >
              <span className="material-symbols-rounded bsi-icon">movie</span>
              <span className="bsi-body">
                <span className="bsi-title">Chỉ video hiện tại</span>
                <span className="bsi-sub">
                  {currentVideoPath ? baseName(currentVideoPath) : '(chưa mở video)'}
                </span>
              </span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
};
