'use client';

import { Toaster } from 'react-hot-toast';
import { useTheme } from 'next-themes';

export default function ThemeToaster() {
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === 'light';

  return (
    <Toaster
      position="top-center"
      reverseOrder={false}
      toastOptions={{
        duration: 3600,
        style: {
          background: isLight ? 'rgba(255, 255, 255, 0.97)' : 'rgba(18, 23, 34, 0.96)',
          border: isLight ? '1px solid rgba(24, 32, 43, 0.13)' : '1px solid rgba(255, 255, 255, 0.12)',
          boxShadow: isLight
            ? '0 18px 48px rgba(24, 32, 43, 0.16)'
            : '0 18px 48px rgba(0, 0, 0, 0.38)',
          color: isLight ? '#18202b' : 'rgba(255, 255, 255, 0.9)',
          maxWidth: 'min(420px, calc(100vw - 32px))',
        },
        success: {
          iconTheme: {
            primary: isLight ? '#187154' : '#68d8a4',
            secondary: isLight ? '#ffffff' : '#121722',
          },
        },
        error: {
          iconTheme: {
            primary: isLight ? '#b4363c' : '#ff9d9d',
            secondary: isLight ? '#ffffff' : '#121722',
          },
        },
      }}
    />
  );
}
