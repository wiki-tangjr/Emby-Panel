'use client';

import { cn } from '@/lib/cn';

interface UpSliderProps {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onValueChange: (value: number) => void;
  className?: string;
  ariaLabel?: string;
}

/**
 * Upstream renders radix `Slider` (assets/slider-*.js) for the 订阅时长 control.
 * radix is not a dependency here, so this is a native range input styled by
 * `.up-range` in globals.css to the same track/range/thumb spec; the filled
 * portion is driven by `--up-range-pct`.
 */
export function UpSlider({
  value,
  min = 0,
  max = 100,
  step = 1,
  onValueChange,
  className,
  ariaLabel,
}: UpSliderProps) {
  const span = max - min || 1;
  const pct = ((Math.min(Math.max(value, min), max) - min) / span) * 100;

  return (
    <input
      type="range"
      data-slot="slider"
      aria-label={ariaLabel}
      className={cn('up-range relative flex w-full touch-none items-center select-none', className)}
      style={{ ['--up-range-pct' as string]: `${pct}%` }}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(event) => onValueChange(Number(event.target.value))}
    />
  );
}
