'use client';

import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import clsx from 'clsx';

interface SwitchProps {
  checked: boolean;
  onChange?: (checked: boolean) => void;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export default function Switch({
  checked,
  onChange,
  onCheckedChange,
  disabled = false,
  size = 'md',
}: SwitchProps) {
  const reduceMotion = useReducedMotion();
  const sizes = {
    sm: { width: 36, height: 20, knob: 16, offset: 2 },
    md: { width: 44, height: 24, knob: 20, offset: 2 },
    lg: { width: 52, height: 28, knob: 24, offset: 2 }
  };

  const currentSize = sizes[size];
  const handleToggle = (nextChecked: boolean) => {
    onCheckedChange?.(nextChecked);
    onChange?.(nextChecked);
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="切换设置"
      className={clsx(
        "ui-switch relative inline-flex items-center cursor-pointer select-none rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400/50 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#141923]",
        disabled && "opacity-50 cursor-not-allowed"
      )}
      onClick={() => handleToggle(!checked)}
      disabled={disabled}
    >
      <motion.div
        className={clsx(
          "ui-switch-track rounded-full transition-colors duration-200 flex items-center",
          checked ? "ui-switch-on bg-blue-600" : "ui-switch-off bg-gray-200 dark:bg-gray-700"
        )}
        style={{ 
          width: currentSize.width, 
          height: currentSize.height,
          padding: currentSize.offset,
          boxSizing: 'border-box'
        }}
      >
        <motion.div
          className="bg-white rounded-full shadow-sm"
          style={{ 
            width: currentSize.knob, 
            height: currentSize.knob,
          }}
          animate={{
            x: checked ? currentSize.width - currentSize.knob - (currentSize.offset * 2) : 0
          }}
          transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 30 }}
        />
      </motion.div>
    </button>
  );
}
