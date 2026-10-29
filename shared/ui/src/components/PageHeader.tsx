'use client';
// A page's title and one-line description (Commands, Automations, Devices…).

import type { ReactNode } from 'react';
import { FONT, T } from '../tokens';

export function PageHeader({ title, description, wide, right }: {
  title: string;
  description?: ReactNode;
  wide: boolean;
  /** Actions at the right, e.g. a ghost button. */
  right?: ReactNode;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
      <div style={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <h1 style={{
          margin: 0, fontFamily: FONT.display, fontSize: wide ? 40 : 30, fontWeight: 600,
          letterSpacing: '-0.035em', lineHeight: 1.05, color: T.text,
        }}>{title}</h1>
        {description && <p style={{ margin: 0, fontSize: 15, color: T.muted, lineHeight: 1.5 }}>{description}</p>}
      </div>
      {right}
    </div>
  );
}
