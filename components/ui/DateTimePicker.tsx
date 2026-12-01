'use client';

import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, Clock, X } from 'lucide-react';
import clsx from 'clsx';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';

dayjs.locale('zh-cn');

interface DateTimePickerProps {
  label?: string;
  value?: string; // ISO string or formatted string
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  error?: string;
  helperText?: string;
  description?: string;
}

export default function DateTimePicker({
  label,
  value,
  onChange,
  placeholder = '请选择时间',
  disabled = false,
  className,
  error,
  helperText,
  description
}: DateTimePickerProps) {
  const reduceMotion = useReducedMotion();
  const [isOpen, setIsOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<'top' | 'bottom'>('bottom');
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedDate = value && dayjs(value).isValid() ? dayjs(value) : null;
  const initialDate = selectedDate ?? dayjs();
  
  // State for the calendar view (current month being displayed)
  const [viewDate, setViewDate] = useState(initialDate);
  
  const time = {
    hour: selectedDate?.hour() ?? 0,
    minute: selectedDate?.minute() ?? 0,
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleToggle = () => {
    if (disabled) return;
    
    if (!isOpen && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        // Estimate height around 350px
        if (spaceBelow < 360) {
            setMenuPosition('top');
        } else {
            setMenuPosition('bottom');
        }
    }
    setIsOpen((open) => !open);
  };

  const closeMenu = () => {
    setIsOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const generateDays = () => {
    const startOfMonth = viewDate.startOf('month');
    const startDay = startOfMonth.day(); // 0 is Sunday
    const daysInMonth = viewDate.daysInMonth();

    const days = [];
    
    // Previous month filler
    const prevMonth = viewDate.subtract(1, 'month');
    const daysInPrevMonth = prevMonth.daysInMonth();
    for (let i = startDay - 1; i >= 0; i--) {
      days.push({
        date: prevMonth.date(daysInPrevMonth - i),
        isCurrentMonth: false
      });
    }

    // Current month
    for (let i = 1; i <= daysInMonth; i++) {
      days.push({
        date: viewDate.date(i),
        isCurrentMonth: true
      });
    }

    // Next month filler
    const remainingCells = 42 - days.length; // 6 rows * 7 cols
    const nextMonth = viewDate.add(1, 'month');
    for (let i = 1; i <= remainingCells; i++) {
      days.push({
        date: nextMonth.date(i),
        isCurrentMonth: false
      });
    }

    return days;
  };

  const handleDateClick = (date: dayjs.Dayjs) => {
    const newDate = date.hour(time.hour).minute(time.minute);
    setViewDate(newDate);
    // Don't close immediately, let user pick time if needed
    onChange(newDate.format('YYYY-MM-DDTHH:mm'));
  };

  const handleTimeChange = (type: 'hour' | 'minute', val: number) => {
    const newTime = { ...time, [type]: val };
    if (selectedDate) {
      const newDate = selectedDate.hour(newTime.hour).minute(newTime.minute);
      onChange(newDate.format('YYYY-MM-DDTHH:mm'));
    }
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange('');
  };

  const weeks = ['日', '一', '二', '三', '四', '五', '六'];

  return (
    <div className={clsx("ui-date-time-picker w-full relative", className)} ref={containerRef}>
      {label && (
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5">
          {label}
        </label>
      )}
      
      <motion.div
        className={clsx(
          "ui-date-time-control flex w-full items-center gap-2 rounded-xl border bg-gray-50 px-4 py-2.5 transition-all duration-200 dark:bg-gray-800/50",
          error
            ? "border-red-500 focus:ring-2 focus:ring-red-500/20"
            : "border-gray-200 dark:border-gray-700 hover:border-blue-400 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500",
          disabled && "opacity-50 cursor-not-allowed bg-gray-100 dark:bg-gray-900",
          isOpen && "ring-2 ring-blue-500/20 border-blue-500"
        )}
      >
        <button
          ref={triggerRef}
          type="button"
          onClick={handleToggle}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && isOpen) {
              event.preventDefault();
              closeMenu();
            }
          }}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
          disabled={disabled}
        >
          <CalendarIcon className={clsx("h-4 w-4 shrink-0", selectedDate ? "text-blue-500" : "text-gray-400")} />
          <span className={clsx("block truncate", !selectedDate && "text-gray-400")}>
              {selectedDate ? selectedDate.format('YYYY-MM-DD HH:mm') : placeholder}
          </span>
        </button>
        {selectedDate && !disabled ? (
           <button
             type="button"
             onClick={handleClear}
             aria-label="清除日期和时间"
             className="rounded-full p-1 transition-colors hover:bg-gray-200 dark:hover:bg-gray-700"
           >
             <X className="w-3 h-3 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300" />
           </button>
        ) : (
           <Clock className="h-4 w-4 shrink-0 text-gray-400" />
        )}
      </motion.div>

      {description && (
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{description}</p>
      )}

      <AnimatePresence>
        {isOpen && (
          <motion.div
            role="dialog"
            aria-label="日期和时间选择器"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeMenu();
              }
            }}
            initial={reduceMotion ? false : { opacity: 0, y: menuPosition === 'bottom' ? -10 : 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduceMotion ? undefined : { opacity: 0, y: menuPosition === 'bottom' ? -10 : 10, scale: 0.95 }}
            transition={reduceMotion ? { duration: 0 } : { duration: 0.2 }}
            className={clsx(
                "ui-date-time-menu absolute z-50 w-[320px] max-w-[calc(100vw-32px)] overflow-hidden rounded-xl border border-gray-200 bg-white p-4 shadow-xl dark:border-gray-700 dark:bg-[#1c2128]",
                menuPosition === 'bottom' ? "top-full mt-2" : "bottom-full mb-2",
                "right-0" // Add right-0 to align to right if it overflows, or adjust logic to detect X overflow
            )}
            style={{ right: 0 }} // Force align right to avoid overflow if input is on the right edge
          >
            {/* Header */}
            <div className="flex items-center justify-between mb-4">
              <button 
                type="button"
                onClick={() => setViewDate(viewDate.subtract(1, 'month'))}
                className="p-1 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg transition-colors"
              >
                <ChevronLeft className="w-5 h-5 text-gray-500" />
              </button>
              <div className="font-medium text-gray-900 dark:text-white">
                {viewDate.format('YYYY年 MM月')}
              </div>
              <button 
                type="button"
                onClick={() => setViewDate(viewDate.add(1, 'month'))}
                className="p-1 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg transition-colors"
              >
                <ChevronRight className="w-5 h-5 text-gray-500" />
              </button>
            </div>

            {/* Weekdays */}
            <div className="grid grid-cols-7 mb-2">
              {weeks.map(week => (
                <div key={week} className="text-center text-xs text-gray-400 font-medium py-1">
                  {week}
                </div>
              ))}
            </div>

            {/* Days */}
            <div className="grid grid-cols-7 gap-1 mb-4">
              {generateDays().map((item, index) => {
                const isSelected = selectedDate && item.date.isSame(selectedDate, 'day');
                const isToday = item.date.isSame(dayjs(), 'day');
                return (
                  <button
                    key={index}
                    type="button"
                    onClick={() => handleDateClick(item.date)}
                    className={clsx(
                      "h-8 w-8 rounded-lg text-sm flex items-center justify-center transition-all",
                      !item.isCurrentMonth && "text-gray-300 dark:text-gray-400",
                      item.isCurrentMonth && !isSelected && "text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800",
                      isSelected && "bg-blue-600 text-white shadow-md shadow-blue-500/30 font-medium",
                      isToday && !isSelected && "text-blue-600 font-medium bg-blue-50 dark:bg-blue-900/20"
                    )}
                  >
                    {item.date.date()}
                  </button>
                );
              })}
            </div>

            {/* Time Picker */}
            <div className="border-t border-gray-100 dark:border-gray-800 pt-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-gray-400" />
                <span className="text-xs text-gray-500">时间</span>
              </div>
              <div className="flex items-center gap-1 bg-gray-50 dark:bg-gray-800 rounded-lg p-1 border border-gray-200 dark:border-gray-700">
                <select 
                  value={time.hour}
                  onChange={(e) => handleTimeChange('hour', parseInt(e.target.value))}
                  className="bg-transparent text-sm font-medium text-gray-900 dark:text-white focus:outline-none cursor-pointer text-center w-10 appearance-none hover:bg-gray-200 dark:hover:bg-gray-700 rounded transition-colors"
                >
                  {Array.from({ length: 24 }).map((_, i) => (
                    <option key={i} value={i}>{i.toString().padStart(2, '0')}</option>
                  ))}
                </select>
                <span className="text-gray-400">:</span>
                <select 
                  value={time.minute}
                  onChange={(e) => handleTimeChange('minute', parseInt(e.target.value))}
                  className="bg-transparent text-sm font-medium text-gray-900 dark:text-white focus:outline-none cursor-pointer text-center w-10 appearance-none hover:bg-gray-200 dark:hover:bg-gray-700 rounded transition-colors"
                >
                  {Array.from({ length: 60 }).map((_, i) => (
                    <option key={i} value={i}>{i.toString().padStart(2, '0')}</option>
                  ))}
                </select>
              </div>
            </div>
            
            {/* Action Buttons */}
             <div className="mt-4 flex justify-end">
                <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    className="text-xs text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 font-medium px-3 py-1.5 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors"
                >
                    确定
                </button>
             </div>
          </motion.div>
        )}
      </AnimatePresence>
      
      {error && <p className="mt-1 text-xs text-red-500">{error}</p>}
      {!error && helperText && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{helperText}</p>}
    </div>
  );
}
