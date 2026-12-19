import React from 'react';

interface ShortcutHelpModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS = [
  ['Space', 'Phát / tạm dừng'],
  ['S / Ctrl+B', 'Cắt câu tại playhead'],
  ['Q / W', 'Cắt bỏ phần trái / phải playhead'],
  ['D', 'Nhân bản câu đang chọn'],
  ['Delete', 'Xóa câu đang chọn'],
  ['Home / End', 'Về đầu / cuối video'],
  ['Up / Down', 'Chọn câu trước / sau'],
  ['Ctrl+F', 'Tìm trong phụ đề'],
  ['Esc', 'Đóng hộp thoại'],
];

export const ShortcutHelpModal: React.FC<ShortcutHelpModalProps> = ({ open, onClose }) => {
  if (!open) return null;
  return (
    <div
      id="shortcut-help-modal"
      className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[90] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 'min(520px, 92vw)',
          background: 'var(--panel)',
          border: '1px solid var(--border-2)',
          borderRadius: 16,
          padding: 18,
          color: 'var(--ink)',
          boxShadow: 'var(--shadow-3)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 12,
          }}
        >
          <strong style={{ fontSize: 14 }}>Phím tắt</strong>
          <button
            type="button"
            onClick={onClose}
            title="Đóng"
            style={{
              background: 'transparent',
              border: 0,
              color: 'var(--mut)',
              cursor: 'pointer',
              display: 'inline-flex',
              padding: 4,
              borderRadius: 6,
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              close
            </span>
          </button>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '130px 1fr',
            gap: '8px 14px',
            fontSize: 12,
            alignItems: 'center',
          }}
        >
          {SHORTCUTS.map(([key, desc]) => (
            <React.Fragment key={key}>
              <kbd
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 11,
                  background: 'var(--elev)',
                  border: '1px solid var(--border-input)',
                  borderRadius: 5,
                  padding: '3px 7px',
                  color: 'var(--accent)',
                  textAlign: 'center',
                }}
              >
                {key}
              </kbd>
              <span style={{ color: 'var(--ink-2)' }}>{desc}</span>
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  );
};
