import { ImageResponse } from 'next/og';
import { OG_PALETTE } from '@/lib/theme';

export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = 'myAI — Mission Control for AI Agents';

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          background: OG_PALETTE.bg,
          color: OG_PALETTE.fg,
          padding: '64px 72px',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 10,
              background: OG_PALETTE.accent,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 24,
              fontWeight: 700,
              color: OG_PALETTE.white,
            }}
          >
            m
          </div>
          <span style={{ fontSize: 24, letterSpacing: '0.14em', textTransform: 'uppercase', color: OG_PALETTE.muted }}>
            Blue Grey Boxes
          </span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ fontSize: 68, fontWeight: 700, lineHeight: 1.08, letterSpacing: '-0.02em' }}>
            myAI · Mission Control
          </div>
          <div style={{ fontSize: 30, color: OG_PALETTE.body, lineHeight: 1.35, maxWidth: 960 }}>
            Multi-agent orchestration where Claude, Codex and Gemini share one git-backed memory.
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 22, color: OG_PALETTE.dim }}>
          <span>myai.bluegreyboxes.com</span>
          <span>AI Agents Architecture</span>
        </div>
      </div>
    ),
    { ...size },
  );
}
