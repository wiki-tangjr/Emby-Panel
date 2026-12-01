'use client';

import React, { useId, useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { ChevronDown, Check } from 'lucide-react';
import clsx from 'clsx';

interface Option {
  label: string;
  value: string | number;
  disabled?: boolean;
}

interface SelectProps {
  label?: string;
  value: string | number;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  error?: string;
  helperText?: string;
  size?: 'sm' | 'md';
  labelClassName?: string;
  helperTextClassName?: string;
  /** Stable trigger id for SSR/hydration-safe label and listbox wiring. */
  id?: string;
}

export default function Select({
  label,
  value,
  onChange,
  options,
  placeholder = '请选择',
  disabled = false,
  className,
  error,
  helperText,
  size = 'md',
  labelClassName,
  helperTextClassName,
  id
}: SelectProps) {
  const reduceMotion = useReducedMotion();
  const [isOpen, setIsOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<'top' | 'bottom'>('bottom');
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const generatedListboxId = useId();
  const listboxId = id ? `${id}-listbox` : generatedListboxId;
  const triggerId = id ?? `${listboxId}-trigger`;

  const selectedOption = options.find(opt => opt.value === value);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const focusOption = (index: number) => {
    requestAnimationFrame(() => optionRefs.current[index]?.focus());
  };

  const getEnabledOptionIndex = (startIndex: number, direction: 1 | -1) => {
    if (options.length === 0) return -1;
    for (let offset = 1; offset <= options.length; offset += 1) {
      const index = (startIndex + direction * offset + options.length) % options.length;
      if (!options[index].disabled) return index;
    }
    return -1;
  };

  const openMenu = (focusIndex?: number) => {
    if (disabled) return;
    if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        if (spaceBelow < 260) {
            setMenuPosition('top');
        } else {
            setMenuPosition('bottom');
        }
    }
    setIsOpen(true);
    if (focusIndex !== undefined) focusOption(focusIndex);
  };

  const handleToggle = () => {
    if (isOpen) {
      setIsOpen(false);
      return;
    }
    openMenu();
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openMenu(selectedIndex >= 0 ? selectedIndex : getEnabledOptionIndex(-1, 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu(selectedIndex >= 0 ? selectedIndex : getEnabledOptionIndex(0, -1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      openMenu(getEnabledOptionIndex(-1, 1));
    } else if (event.key === 'End') {
      event.preventDefault();
      openMenu(getEnabledOptionIndex(0, -1));
    } else if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      setIsOpen(false);
    }
  };

  const handleSelect = (option: Option) => {
    if (option.disabled) return;
    onChange(String(option.value));
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const handleOptionKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextIndex = getEnabledOptionIndex(index, 1);
      if (nextIndex >= 0) optionRefs.current[nextIndex]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const previousIndex = getEnabledOptionIndex(index, -1);
      if (previousIndex >= 0) optionRefs.current[previousIndex]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      const firstIndex = getEnabledOptionIndex(-1, 1);
      if (firstIndex >= 0) optionRefs.current[firstIndex]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      const lastIndex = getEnabledOptionIndex(0, -1);
      if (lastIndex >= 0) optionRefs.current[lastIndex]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setIsOpen(false);
      triggerRef.current?.focus();
    } else if (event.key === 'Tab') {
      setIsOpen(false);
    }
  };

  return (
    <div className={clsx("ui-select w-full", className)}>
      {label && (
        <label htmlFor={triggerId} className={clsx("block font-medium text-gray-700 dark:text-gray-300 mb-1.5", labelClassName || "text-sm")}>
          {label}
        </label>
      )}
      
      <div className="relative" ref={containerRef}>
        <motion.button
          ref={triggerRef}
          type="button"
          id={triggerId}
          whileTap={reduceMotion ? undefined : { scale: 0.98 }}
          onClick={handleToggle}
          onKeyDown={handleTriggerKeyDown}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          className={clsx(
            "ui-select-trigger w-full bg-gray-50 dark:bg-white/[0.045] border rounded-xl flex items-center justify-between text-left transition-all duration-200",
            size === 'sm' ? "px-3 py-1.5 text-sm" : "px-4 py-2.5",
            error
              ? "border-red-500 focus:ring-2 focus:ring-red-500/20"
              : "border-gray-200 dark:border-white/10 focus:ring-2 focus:ring-orange-400/20 focus:border-orange-400/60",
            disabled && "opacity-50 cursor-not-allowed bg-gray-100 dark:bg-gray-900",
            isOpen && "ring-2 ring-orange-400/20 border-orange-400/60"
          )}
          disabled={disabled}
        >
          <span className={clsx("block truncate", !selectedOption && "text-gray-400")}>
            {selectedOption ? selectedOption.label : placeholder}
          </span>
          <ChevronDown 
              className={clsx(
                  "w-4 h-4 text-gray-400 transition-transform duration-200",
                  isOpen && "transform rotate-180"
              )} 
          />
        </motion.button>

        <AnimatePresence>
          {isOpen && (
            <motion.div
              id={listboxId}
              role="listbox"
              initial={reduceMotion ? false : { opacity: 0, y: menuPosition === 'bottom' ? -10 : 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0, y: menuPosition === 'bottom' ? -10 : 10 }}
              transition={reduceMotion ? { duration: 0 } : { duration: 0.15 }}
              className={clsx(
                  "ui-select-menu absolute z-50 w-full bg-white dark:bg-[#141923] border border-gray-200 dark:border-white/10 rounded-xl shadow-lg shadow-black/20 max-h-60 overflow-auto py-1",
                  menuPosition === 'bottom' ? "top-full mt-1" : "bottom-full mb-1"
              )}
            >
              {options.map((option, index) => (
                <button
                  key={option.value}
                  ref={(element) => { optionRefs.current[index] = element; }}
                  type="button"
                  onClick={() => handleSelect(option)}
                  onKeyDown={(event) => handleOptionKeyDown(event, index)}
                  role="option"
                  aria-selected={option.value === value}
                  className={clsx(
                    "ui-select-option w-full px-4 py-2 text-left text-sm flex items-center justify-between hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors",
                    option.value === value ? "text-orange-600 dark:text-orange-300 bg-orange-50 dark:bg-orange-400/10" : "text-gray-700 dark:text-gray-300",
                    option.disabled && "opacity-50 cursor-not-allowed"
                  )}
                  disabled={option.disabled}
                >
                  <span className={clsx("block truncate", option.value === value && "font-medium")}>
                    {option.label}
                  </span>
                  {option.value === value && (
                    <Check className="w-4 h-4 text-orange-600 dark:text-orange-300" />
                  )}
                </button>
              ))}
              {options.length === 0 && (
                  <div className="ui-select-empty px-4 py-3 text-sm text-gray-500 text-center">
                      暂无选项
                  </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      
      {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
      {!error && helperText && <p className={clsx("mt-1 text-gray-500 dark:text-gray-400", helperTextClassName || "text-xs")}>{helperText}</p>}
    </div>
  );
}
