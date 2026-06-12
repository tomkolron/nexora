'use client';

type Props = {
  size?: 'sm' | 'lg';
};

export default function NexoraLogo({ size = 'sm' }: Props) {
  const tileSize = size === 'lg' ? 32 : 25;
  const radius = size === 'lg' ? 9 : 7;
  const nFontSize = size === 'lg' ? 18 : 16;
  const wordmarkSize = size === 'lg' ? 26 : 21;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
      <div style={{
        width: tileSize, height: tileSize, borderRadius: radius,
        background: '#a78bfa', display: 'flex', alignItems: 'center',
        justifyContent: 'center', flexShrink: 0,
      }}>
        <span style={{
          fontFamily: 'var(--font-space-grotesk, "Space Grotesk", system-ui, sans-serif)',
          fontWeight: 700, fontSize: nFontSize, color: '#16181f',
          lineHeight: 1, userSelect: 'none',
        }}>N</span>
      </div>
      <span style={{
        fontFamily: 'var(--font-space-grotesk, "Space Grotesk", system-ui, sans-serif)',
        fontWeight: 700, fontSize: wordmarkSize, color: '#ffffff',
        letterSpacing: '-0.02em', lineHeight: 1,
      }}>Nexora</span>
    </div>
  );
}
