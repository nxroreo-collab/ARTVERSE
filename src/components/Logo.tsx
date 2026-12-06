export function LogoMark({ size = 36, bold }: {size?: number; bold?: boolean}) {
  return <img src={bold || size <= 32 ? '/favicon.svg' : '/artverse-mark.svg'} width={size} height={size} alt="绘界 ARTVERSE" style={{display:'block',flex:'none'}} />;
}

export function LogoLockup({
  size = 36,
  dark = false,
  showSub = true,
}: {
  size?: number;
  dark?: boolean;
  showSub?: boolean;
}) {
  const cjk = Math.round(size * 0.66);
  const sub = Math.max(8, Math.round(size * 0.2));
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: Math.round(size * 0.3) }}>
      <LogoMark size={size} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: Math.round(size * 0.06) }}>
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
        {showSub && (
          <span
            style={{
              fontSize: sub,
              fontWeight: 500,
              lineHeight: 1,
              letterSpacing: '0.16em',
              color: dark ? '#B9BEC8' : 'var(--c-brand-ink)',
              fontFamily: 'var(--font-display, "Plus Jakarta Sans", sans-serif)',
            }}
          >
            ARTVERSE
          </span>
        )}
      </div>
    </div>
  );
}
