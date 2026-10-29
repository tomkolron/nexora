'use client';

import { NEXORA_MARK } from '../logoMark';
import { FONT, T } from '../tokens';

type Props = {
  size?: 'sm' | 'lg';
  /** Just the mark, without the "Nexora" wordmark. */
  markOnly?: boolean;
};

export default function NexoraLogo({ size = 'sm', markOnly = false }: Props) {
  const mark = size === 'lg' ? 32 : 26;
  const radius = size === 'lg' ? 9 : 7;
  const wordmarkSize = size === 'lg' ? 26 : 21;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={NEXORA_MARK} alt="" width={mark} height={mark} style={{ borderRadius: radius, flexShrink: 0, display: 'block' }} />
      {!markOnly && (
        <span style={{
          fontFamily: FONT.display, fontWeight: 600, fontSize: wordmarkSize, color: T.text,
          letterSpacing: '-0.025em', lineHeight: 1,
        }}>Nexora</span>
      )}
    </div>
  );
}
