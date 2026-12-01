'use client';

import { useEffect, useRef } from 'react';
import QRCodeStyling from 'qr-code-styling';
import { useUiCopy } from '@/context/useUiCopy';

/**
 * Transcription of upstream's `Us` (security-CR0V9N5l.js): the authenticator QR
 * is drawn **in the browser** with qr-code-styling rather than shipped as a
 * server-rendered data URI, using rounded dots, extra-rounded corner squares
 * and a hard white background inside a 184x184 box with `p-3` padding.
 *
 * The white slab is not decoration: authenticator cameras need a quiet zone,
 * and in dark mode the surrounding dialog is near-black, so the QR keeps its own
 * light plate at all times.
 */
const QR_SIZE = 184;
const QR_DARK = '#18181b';
const QR_LIGHT = '#ffffff';

export default function UpQrCode({ value }: { value: string }) {
  const copy = useUiCopy();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !value) return;
    // Re-rendering on a new secret must not stack two canvases.
    container.innerHTML = '';
    const qr = new QRCodeStyling({
      width: QR_SIZE,
      height: QR_SIZE,
      data: value,
      dotsOptions: { type: 'rounded', color: QR_DARK },
      cornersSquareOptions: { type: 'extra-rounded', color: QR_DARK },
      backgroundOptions: { color: QR_LIGHT },
    });
    qr.append(container);
  }, [value]);

  return (
    <div className="mx-auto w-fit rounded-2xl border border-border/70 bg-white p-3 shadow-sm">
      <div ref={containerRef} aria-label={copy.ui_qr_authenticator_aria} role="img" />
    </div>
  );
}
