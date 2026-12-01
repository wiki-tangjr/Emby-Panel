'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import QRCodeStyling from 'qr-code-styling';
import { cn } from '@/lib/cn';
import { useUiCopy } from '@/context/useUiCopy';

/**
 * Upstream draws every payment QR **in the browser** with `qr-code-styling`
 * (subscription-plans chunk): rounded dots, extra-rounded corner squares, dot
 * corner dots, `margin: 4`, rendered as SVG and then stretched to the box.
 *
 * The white slab is functional, not decoration: scanners need a quiet zone and
 * in dark mode the surrounding dialog is near-black, so the plate keeps its own
 * light background at all times.
 */
const QR_SIZE = 220;

export function UpQrPlate({
  value,
  color,
  className,
  children,
}: {
  value: string | null | undefined;
  /** Dot/corner colour; upstream uses `#ea580c` for epay and `#059669` for crypto. */
  color: string;
  className?: string;
  /** Extra layers inside the plate, e.g. upstream's hover 扫描充值 curtain. */
  children?: ReactNode;
}) {
  const copy = useUiCopy();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !value) return;
    // Re-rendering for a new address must not stack two SVGs.
    container.innerHTML = '';
    const qr = new QRCodeStyling({
      width: QR_SIZE,
      height: QR_SIZE,
      type: 'svg',
      data: value,
      dotsOptions: { type: 'rounded', color },
      backgroundOptions: { color: '#ffffff' },
      cornersSquareOptions: { type: 'extra-rounded', color },
      cornersDotOptions: { type: 'dot', color },
      margin: 4,
    });
    qr.append(container);
    const svg = container.querySelector('svg');
    if (svg) {
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
    }
  }, [value, color]);

  return (
    <div
      className={cn(
        'p-3 bg-foreground/5 backdrop-blur-3xl rounded-3xl border border-foreground/10 relative overflow-hidden',
        className,
      )}
    >
      <div ref={containerRef} className="w-[220px] h-[220px] bg-white rounded-xl overflow-hidden" role="img" aria-label={copy.ui_qr_payment_aria} />
      {children}
    </div>
  );
}
