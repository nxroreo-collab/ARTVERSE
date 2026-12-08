export function LogoMark({ size = 36, bold }: {size?: number; bold?: boolean}) {
  return <img src={bold || size <= 32 ? '/favicon.svg' : '/artverse-mark.svg'} width={size} height={size} alt="绘界 ARTVERSE" style={{display:'block',flex:'none'}} />;
}

export function LogoLockup({
  size = 36,
  dark = false,
  showSub = true,
  version,
  edition,
}: {
  size?: number;
  dark?: boolean;
  showSub?: boolean;
  version?: string;
  edition?: string;
}) {
  const cjk = Math.round(size * 0.62);
  const sub = Math.max(8, Math.round(size * 0.2));
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: Math.round(size * 0.28), minWidth: 0 }}>
      <LogoMark size={size} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: Math.round(size * 0.08), minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            style={{
              fontSize: cjk,
              fontWeight: 700,
              lineHeight: 1,
              letterSpacing: '0.01em',
              color: dark ? '#fff' : 'var(--c-ink)',
            }}
          >
            绘界
          </span>
          {version && (
            <span
              className="brand-version-badge"
              style={
                dark
                  ? {
                      background: 'rgba(255,255,255,0.14)',
                      color: '#E2E8F0',
                      borderColor: 'rgba(255,255,255,0.18)',
                    }
                  : undefined
              }
            >
              {version}
            </span>
          )}
        </div>
        {showSub && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
            <span
              style={{
                fontSize: sub,
                fontWeight: 600,
                lineHeight: 1,
                letterSpacing: '0.14em',
                color: dark ? '#B9BEC8' : 'var(--c-brand-ink)',
                fontFamily: 'var(--font-display, "Plus Jakarta Sans", sans-serif)',
              }}
            >
              ARTVERSE
            </span>
            {edition && (
              <span
                style={{
                  fontSize: 10,
                  fontWeight: 500,
                  lineHeight: 1,
                  color: dark ? 'rgba(255,255,255,0.62)' : 'var(--c-muted-2)',
                  whiteSpace: 'nowrap',
                }}
              >
                · {edition}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
