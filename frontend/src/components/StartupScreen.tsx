import React, { useEffect, useState } from 'react';

export interface StartupScreenProps {
  visible: boolean;
  exiting: boolean;
  pct: number;
  label: string;
  hint?: string;
  error?: { title: string; detail?: string } | null;
  onRetry: () => void;
}

export const StartupScreen: React.FC<StartupScreenProps> = ({
  visible,
  exiting,
  pct,
  label,
  hint = '',
  error = null,
  onRetry,
}) => {
  const [logoFailed, setLogoFailed] = useState(false);
  const [slowHint, setSlowHint] = useState(false);

  useEffect(() => {
    if (!visible || exiting || error) {
      setSlowHint(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowHint(true), 4500);
    return () => window.clearTimeout(timer);
  }, [visible, exiting, error]);

  if (!visible) return null;

  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const effectiveHint = error
    ? 'Vui lòng thử kết nối lại hoặc xem chi tiết bên dưới.'
    : hint || (slowHint && clamped < 95 ? 'Khởi động lần đầu có thể mất vài giây...' : '');

  return (
    <div
      className={`ps-splash${exiting ? ' is-exiting' : ''}${error ? ' is-error' : ''}`}
      role={exiting ? undefined : 'status'}
      aria-live="polite"
      aria-hidden={exiting}
    >
      <div className="ps-splash-inner">
        <div className="ps-splash-mark">
          {!logoFailed ? (
            <img
              src="./logo-192.png"
              alt="PaselSub"
              onError={() => setLogoFailed(true)}
            />
          ) : (
            <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
              <rect x="14" y="10" width="7" height="44" rx="3.5" fill="#e2b451" />
              <rect x="26" y="10" width="7" height="27" rx="3.5" fill="#e2b451" />
              <rect x="38" y="14" width="7" height="19" rx="3.5" fill="#e2b451" />
              <rect x="50" y="18" width="6" height="11" rx="3" fill="#e2b451" />
              <rect x="26" y="42" width="29" height="6" rx="3" fill="#e2b451" />
              <rect x="26" y="51" width="18" height="5" rx="2.5" fill="#e9e9e7" />
            </svg>
          )}
        </div>

        <h1 className="ps-splash-wordmark">
          PASEL<span>SUB</span>
        </h1>
        <p className="ps-splash-tagline">Studio Phụ Đề &amp; Lồng Tiếng</p>

        <div className="ps-splash-progress">
          <div
            className="ps-splash-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={clamped}
          >
            <div className="ps-splash-fill" style={{ width: `${clamped}%` }} />
          </div>

          <div className="ps-splash-meta">
            <span className="ps-splash-status">{error ? error.title : label}</span>
            <span className="ps-splash-pct">{clamped}%</span>
          </div>

          <div className={`ps-splash-hint${effectiveHint ? ' visible' : ''}`}>{effectiveHint}</div>

          {error && (
            <div className="ps-splash-error">
              <button type="button" className="ps-splash-retry" onClick={onRetry}>
                Thử lại
              </button>
              {error.detail && (
                <details className="ps-splash-details">
                  <summary>Xem chi tiết kỹ thuật</summary>
                  <pre>{error.detail}</pre>
                </details>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="ps-splash-footer">v1.0.0</div>
    </div>
  );
};
