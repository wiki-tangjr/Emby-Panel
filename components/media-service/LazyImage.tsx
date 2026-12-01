'use client';

import { useEffect, useRef, useState } from 'react';

type LazyImageProps = React.ImgHTMLAttributes<HTMLImageElement> & {
  src?: string;
  /** Viewport margin before the image starts loading. Upstream uses 200px. */
  rootMargin?: string;
};

/**
 * Port of upstream's LazyImage (assets/LazyImage-VNPmjnam.js).
 *
 * Keeps `src` unset until the element is near the viewport so a 100-poster grid
 * does not decode everything at once. Falls back to eager loading when
 * IntersectionObserver is unavailable.
 */
export default function LazyImage({ src, alt = '', rootMargin = '200px', ...rest }: LazyImageProps) {
  const ref = useRef<HTMLImageElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (visible || !src || typeof IntersectionObserver === 'undefined') return;
    const node = ref.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible, src, rootMargin]);

  const eager = typeof IntersectionObserver === 'undefined';

  return (
    <img
      ref={ref}
      src={visible || eager ? src : undefined}
      alt={alt}
      decoding="async"
      {...rest}
    />
  );
}
