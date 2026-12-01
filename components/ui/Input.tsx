'use client';

import React, { forwardRef, useId } from 'react';
import { motion, HTMLMotionProps, useReducedMotion } from 'framer-motion';
import clsx from 'clsx';

interface InputProps extends Omit<HTMLMotionProps<"input">, "ref"> {
  label?: string;
  error?: string;
  success?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  icon?: React.ReactNode;
  helperText?: React.ReactNode;
  description?: React.ReactNode;
  labelClassName?: string;
  helperTextClassName?: string;
}

const Input = forwardRef<HTMLInputElement, InputProps>(({
  className,
  label,
  error,
  success,
  leftIcon,
  rightIcon,
  icon,
  helperText,
  description,
  disabled,
  labelClassName,
  helperTextClassName,
  id,
  ...props
}, ref) => {
  const reduceMotion = useReducedMotion();
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const resolvedLeftIcon = leftIcon ?? icon;
  const resolvedHelperText = helperText ?? description;
  return (
    <div className={clsx("ui-input w-full", className)}>
      {label && (
        <label htmlFor={inputId} className={clsx("block font-medium text-gray-700 dark:text-gray-300 mb-1.5", labelClassName || "text-sm")}>
          {label}
        </label>
      )}
      <div className="relative">
        {resolvedLeftIcon && (
          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none z-10">
            {resolvedLeftIcon}
          </div>
        )}
        <motion.input
          ref={ref}
          id={inputId}
          whileFocus={reduceMotion ? undefined : { scale: 1.01 }}
          className={clsx(
            "ui-input-control w-full px-4 py-2.5 bg-gray-50 dark:bg-white/[0.045] border rounded-xl focus:outline-none transition-all duration-200 relative",
            error
              ? "border-red-500 focus:ring-2 focus:ring-red-500/20"
              : success
                ? "border-green-500 focus:ring-2 focus:ring-green-500/20 focus:border-green-500"
                : "border-gray-200 dark:border-white/10 focus:ring-2 focus:ring-orange-400/20 focus:border-orange-400/60",
            resolvedLeftIcon && "pl-10",
            rightIcon && "pr-10",
            disabled && "opacity-50 cursor-not-allowed bg-gray-100 dark:bg-gray-900"
          )}
          disabled={disabled}
          {...props}
        />
        {rightIcon && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none z-10">
            {rightIcon}
          </div>
        )}
      </div>
      {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
      {!error && resolvedHelperText && <div className={clsx("mt-1 text-gray-500 dark:text-gray-400", helperTextClassName || "text-xs")}>{resolvedHelperText}</div>}
    </div>
  );
});

Input.displayName = 'Input';

export default Input;
