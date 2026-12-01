'use client';
import { useState, useRef, useEffect, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { Sun, Moon, Globe, ChevronDown, Check } from 'lucide-react';
import clsx from 'clsx';
import { useLanguage } from '@/context/LanguageContext';
import { useTheme } from "next-themes";
import { Locale } from '@/locales/dictionary';
import { updatePointerGlowPosition } from '@/lib/pointer-glow';

function subscribeToHydration() {
    return () => {};
}

function getClientSnapshot() {
    return true;
}

function getServerSnapshot() {
    return false;
}

type HeaderControlsProps = {
    className?: string;
    hideThemeSwitcher?: boolean;
    /**
     * Hides the language menu. The admin console is our own Chinese-only
     * surface (zero `useLanguage` consumers under `app/admin`), so offering the
     * switcher there produced a half-translated shell: the menu itself changed
     * language while every table, dialog and toast stayed Chinese.
     */
    hideLanguageSwitcher?: boolean;
    compact?: boolean;
    /** Stable DOM id prefix. Prefer this over React's tree-position-derived useId
     * for duplicated desktop/mobile control pairs so SSR and hydration agree. */
    idPrefix?: string;
};

const controlsCopy: Record<Locale, { language: string; switchToLight: string; switchToDark: string }> = {
    zh: { language: '选择语言', switchToLight: '切换到亮色主题', switchToDark: '切换到暗色主题' },
    'zh-TW': { language: '選擇語言', switchToLight: '切換到亮色主題', switchToDark: '切換到暗色主題' },
    en: { language: 'Choose language', switchToLight: 'Switch to light theme', switchToDark: 'Switch to dark theme' },
    ko: { language: '언어 선택', switchToLight: '라이트 테마로 전환', switchToDark: '다크 테마로 전환' },
    ja: { language: '言語を選択', switchToLight: 'ライトテーマに切り替え', switchToDark: 'ダークテーマに切り替え' },
};

type ThemeName = 'light' | 'dark';

function ThemeToggleButton({
    label,
    onClick,
    tabIndex,
}: {
    label: string;
    onClick: () => void;
    tabIndex?: number;
}) {
    return (
        <button
            type="button"
            data-theme-toggle="true"
            aria-label={label}
            title={label}
            onClick={onClick}
            tabIndex={tabIndex}
            className="theme-toggle-button relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full text-content outline-none transition-[transform,background-color,border-color,color,box-shadow,opacity] duration-base ease-spring active:scale-[0.96] focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
            <Sun className="h-4 w-4 rotate-0 scale-100 transition-transform duration-slow ease-out dark:-rotate-90 dark:scale-0" />
            <Moon className="absolute h-4 w-4 rotate-90 scale-0 transition-transform duration-slow ease-out dark:rotate-0 dark:scale-100" />
        </button>
    );
}

export default function HeaderControls({ className, hideThemeSwitcher = false, hideLanguageSwitcher = false, compact = false, idPrefix }: HeaderControlsProps) {
    const { locale, setLocale } = useLanguage();
    const { setTheme, resolvedTheme } = useTheme();
    const mounted = useSyncExternalStore(subscribeToHydration, getClientSnapshot, getServerSnapshot);
    const [isLangOpen, setIsLangOpen] = useState(false);
    const controlsRef = useRef<HTMLDivElement>(null);
    const langMenuRef = useRef<HTMLDivElement>(null);
    const langTriggerRef = useRef<HTMLButtonElement>(null);
    const themeTransitionRef = useRef<object | null>(null);
    const stablePrefix = idPrefix ?? `header-controls-${compact ? 'compact' : 'desktop'}-${(className ?? 'default').replace(/[^a-zA-Z0-9_-]+/g, '-')}`;
    const languageMenuId = `${stablePrefix}-language-menu`;

    useEffect(() => {
        if (!isLangOpen) return;

        const handleClickOutside = (event: MouseEvent) => {
            if (controlsRef.current && !controlsRef.current.contains(event.target as Node)) {
                setIsLangOpen(false);
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                // This popover can live inside the mobile navigation dialog. Consume
                // Escape so the parent dialog remains available after closing it.
                event.stopImmediatePropagation();
                if (isLangOpen) {
                    setIsLangOpen(false);
                    langTriggerRef.current?.focus();
                }
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown, true);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown, true);
        };
    }, [isLangOpen]);

    const languages: { code: Locale; label: string }[] = [
        { code: 'zh', label: '简体中文' },
        { code: 'zh-TW', label: '繁體中文' },
        { code: 'en', label: 'English' },
        { code: 'ko', label: '한국어' },
        { code: 'ja', label: '日本語' },
    ];
    const currentLangLabel = languages.find(l => l.code === locale)?.label || 'Language';
    const copy = controlsCopy[locale];

    const getLanguageOptions = () => Array.from(
        langMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []
    );

    const focusLanguageOption = (position: 'first' | 'last' | 'next' | 'previous', currentTarget?: EventTarget | null) => {
        const options = getLanguageOptions();
        if (!options.length) return;

        const currentIndex = currentTarget instanceof HTMLElement ? options.indexOf(currentTarget as HTMLButtonElement) : -1;
        const targetIndex = position === 'first'
            ? 0
            : position === 'last'
                ? options.length - 1
                : position === 'next'
                    ? (currentIndex + 1 + options.length) % options.length
                    : (currentIndex - 1 + options.length) % options.length;
        options[targetIndex]?.focus();
    };

    const openLanguageMenu = (position: 'first' | 'last') => {
        setIsLangOpen(true);
        window.requestAnimationFrame(() => focusLanguageOption(position));
    };

    const isDarkTheme = mounted && resolvedTheme === 'dark';
    const themeToggleLabel = isDarkTheme ? copy.switchToLight : copy.switchToDark;

    const handleThemeChange = (newTheme: ThemeName) => {
        setIsLangOpen(false);
        const transitionDocument = document as Document & {
            startViewTransition?: (update: () => void) => { ready: Promise<void>; finished: Promise<void> };
        };
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        if (!transitionDocument.startViewTransition || reduceMotion) {
            setTheme(newTheme);
            return;
        }

        const root = document.documentElement;
        root.classList.add('theme-vt');
        const transition = transitionDocument.startViewTransition(() => {
            flushSync(() => setTheme(newTheme));
        });
        themeTransitionRef.current = transition;
        // Resizing, rotating or starting another transition can skip the
        // animation. `ready` rejects in that case even though the theme update
        // succeeds; consuming `finished` alone does not handle that rejection.
        void transition.ready.catch(() => {});
        const finish = () => {
            if (themeTransitionRef.current !== transition) return;
            themeTransitionRef.current = null;
            root.classList.remove('theme-vt');
        };
        void transition.finished.then(finish, (error: unknown) => {
            finish();
            console.error('Theme transition update failed:', error);
        });
    };

    const toggleTheme = () => handleThemeChange(isDarkTheme ? 'light' : 'dark');

    const selectLanguage = (newLocale: Locale) => {
        setLocale(newLocale);
        setIsLangOpen(false);

        // A selected option remains mounted during the close animation. Return focus
        // to its visible trigger so a following Escape reaches the mobile drawer.
        window.requestAnimationFrame(() => {
            langTriggerRef.current?.focus();
        });
    };

    if (compact) {
        return (
            <div
                ref={controlsRef}
                className={clsx("relative inline-flex items-center gap-1", className)}
                onPointerMove={updatePointerGlowPosition}
            >
                {!hideThemeSwitcher && (
                    <ThemeToggleButton label={themeToggleLabel} onClick={toggleTheme} />
                )}

                {!hideLanguageSwitcher && (
                    <div className="relative" ref={langMenuRef}>
                        <button
                            ref={langTriggerRef}
                            type="button"
                            onClick={() => setIsLangOpen((value) => !value)}
                            onKeyDown={(event) => {
                                if (event.key === 'ArrowDown' || event.key === 'Home') {
                                    event.preventDefault();
                                    openLanguageMenu('first');
                                }
                                if (event.key === 'ArrowUp' || event.key === 'End') {
                                    event.preventDefault();
                                    openLanguageMenu('last');
                                }
                            }}
                            aria-expanded={isLangOpen}
                            aria-controls={languageMenuId}
                            aria-label={copy.language}
                            title={currentLangLabel}
                            data-pointer-glow="true"
                            className="header-language-compact-trigger flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/72 shadow-sm transition-colors duration-200 hover:bg-white/[0.12] hover:text-white active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                        >
                            <Globe className="h-3.5 w-3.5" strokeWidth={2} />
                            <span className="sr-only">{currentLangLabel}</span>
                        </button>

                        <div
                            id={languageMenuId}
                            role="menu"
                            data-language-popover="true"
                            aria-label={copy.language}
                            aria-hidden={!isLangOpen}
                            className={clsx(
                                "header-language-menu header-language-compact-menu pg-float absolute right-0 top-[calc(100%+8px)] z-50 w-[184px] origin-top-right overflow-hidden rounded-2xl p-1.5 transition-[opacity,transform] duration-200 ease-[cubic-bezier(.22,1,.36,1)]",
                                isLangOpen ? "translate-y-0 scale-100 opacity-100" : "pointer-events-none -translate-y-1.5 scale-[.97] opacity-0"
                            )}
                            onKeyDown={(event) => {
                                if (event.key === 'ArrowDown') {
                                    event.preventDefault();
                                    focusLanguageOption('next', event.target);
                                }
                                if (event.key === 'ArrowUp') {
                                    event.preventDefault();
                                    focusLanguageOption('previous', event.target);
                                }
                                if (event.key === 'Home') {
                                    event.preventDefault();
                                    focusLanguageOption('first');
                                }
                                if (event.key === 'End') {
                                    event.preventDefault();
                                    focusLanguageOption('last');
                                }
                            }}
                        >
                            {languages.map((lang) => (
                                <button
                                    type="button"
                                    key={lang.code}
                                    onClick={() => selectLanguage(lang.code)}
                                    tabIndex={isLangOpen ? 0 : -1}
                                    role="menuitemradio"
                                    aria-checked={locale === lang.code}
                                    data-pointer-glow="true"
                                    className={clsx(
                                        "header-language-option flex min-h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-xs font-medium transition-colors duration-200 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/65",
                                        locale === lang.code ? "bg-white/[0.1] text-white" : "text-white/62 hover:bg-white/[0.07] hover:text-white/88"
                                    )}
                                >
                                    <span>{lang.label}</span>
                                    {locale === lang.code && <Check className="h-3.5 w-3.5 text-sky-200" />}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div
            ref={controlsRef}
            className={clsx("flex items-center gap-4", className)}
            onPointerMove={updatePointerGlowPosition}
        >
            {/* Upstream uses one outline pill that toggles between light and dark. */}
            {!hideThemeSwitcher && (
                <ThemeToggleButton
                    label={themeToggleLabel}
                    onClick={toggleTheme}
                />
            )}
            
            {/* Language Switcher Dropdown */}
            {!hideLanguageSwitcher && (
            <div className="relative" ref={langMenuRef}>
                <button 
                    ref={langTriggerRef}
                    type="button"
                    onClick={() => setIsLangOpen((value) => !value)}
                    onKeyDown={(event) => {
                        if (event.key === 'ArrowDown' || event.key === 'Home') {
                            event.preventDefault();
                            openLanguageMenu('first');
                        }
                        if (event.key === 'ArrowUp' || event.key === 'End') {
                            event.preventDefault();
                            openLanguageMenu('last');
                        }
                    }}
                    aria-expanded={isLangOpen}
                    aria-controls={languageMenuId}
                    aria-label={copy.language}
                    title={copy.language}
                    data-pointer-glow="true"
                    className="header-language-trigger flex h-10 items-center gap-2 rounded-full border border-white/10 bg-white/6 px-3 py-1.5 shadow-sm transition-colors active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#11141d]"
                >
                    <Globe className="w-4 h-4 text-white/55" />
                    <span className="text-sm font-medium text-white/82">{currentLangLabel}</span>
                    <ChevronDown className={clsx("w-3.5 h-3.5 text-white/45 transition-transform duration-200", isLangOpen && "rotate-180")} />
                </button>

                {/* Dropdown Menu */}
                <div className={clsx(
                    "header-language-menu pg-float absolute top-full right-0 z-50 mt-2 w-[184px] origin-top-right overflow-hidden rounded-2xl p-1.5 transition-[opacity,transform] duration-200 ease-[cubic-bezier(.22,1,.36,1)]",
                    isLangOpen ? "translate-y-0 scale-100 opacity-100" : "pointer-events-none -translate-y-1.5 scale-[.97] opacity-0"
                )} id={languageMenuId} role="menu" aria-hidden={!isLangOpen} onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        focusLanguageOption('next', event.target);
                    }
                    if (event.key === 'ArrowUp') {
                        event.preventDefault();
                        focusLanguageOption('previous', event.target);
                    }
                    if (event.key === 'Home') {
                        event.preventDefault();
                        focusLanguageOption('first');
                    }
                    if (event.key === 'End') {
                        event.preventDefault();
                        focusLanguageOption('last');
                    }
                }}>
                    <div className="py-1">
                        {languages.map((lang) => (
                            <button
                                type="button"
                                key={lang.code}
                                onClick={() => {
                                    selectLanguage(lang.code);
                                }}
                                tabIndex={isLangOpen ? 0 : -1}
                                role="menuitemradio"
                                aria-checked={locale === lang.code}
                                data-pointer-glow="true"
                                className={clsx(
                                    "header-language-option flex w-full items-center justify-between px-4 py-2.5 text-left text-sm font-medium transition-colors active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/65",
                                    locale === lang.code 
                                        ? "bg-white/8 text-orange-300" 
                                        : "text-white/78"
                                )}
                            >
                                {lang.label}
                                {locale === lang.code && <Check size={14} />}
                            </button>
                        ))}
                    </div>
                </div>
            </div>
            )}
        </div>
    );
}
