import type { Metadata, Viewport } from "next";
import "./globals.css";
import { prisma } from "@/lib/prisma";
import { existingLocalImageOrEmpty } from "@/lib/local-assets.server";
import { whiteLabelText } from "@/lib/white-label-text";

import { LanguageProvider } from "@/context/LanguageContext";
import { ThemeProvider } from "@/components/theme-provider";
import ThemeToaster from "@/components/ThemeToaster";
import RouteTransitionListener from "@/components/RouteTransitionListener";

// Site settings, including the white-label logo/favicon, are mutable at runtime.
// Keep metadata request-scoped so an admin save is reflected on the next page load
// instead of being frozen in the static root-layout metadata cache.
export const dynamic = 'force-dynamic';

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export async function generateMetadata(): Promise<Metadata> {
  try {
    const settings = await prisma.systemSetting.findMany({
      where: {
        key: {
          in: ['site_name', 'site_description', 'site_logo']
        }
      }
    });

    const config = settings.reduce((acc, curr) => ({
      ...acc,
      [curr.key]: curr.value
    }), {} as Record<string, string>);

    // The admin-configured logo is part of the white-label surface too.  The
    // old app/favicon.ico remained mounted in every browser tab even after an
    // operator changed the site logo in Settings, making the upstream/default
    // icon impossible to replace consistently.  Only publish an existing
    // local asset; invalid or deleted values use our local fallback.
    const logo = existingLocalImageOrEmpty(config.site_logo) || '/logo.png';

    return {
      title: whiteLabelText(config.site_name) || "视屿影业",
      description: whiteLabelText(config.site_description) || "视屿影业媒体服务平台",
      icons: {
        icon: logo,
        apple: logo,
      },
    };
  } catch {
    return {
      title: "视屿影业",
      description: "视屿影业媒体服务平台",
      icons: {
        icon: '/logo.png',
        apple: '/logo.png',
      },
    };
  }
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        {/*
         * Pre-hydration locale. The server always renders `lang="zh-CN"` (there is
         * no locale in the request), and LanguageContext can only fix it in an
         * effect - so every non-zh visit first paints a document claiming to be
         * Chinese. Screen readers pick the wrong voice and automation can read the
         * shell before the locale lands. Applying it inline, before first paint,
         * is the same trick `next-themes` uses for the theme class.
         */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var v=localStorage.getItem('site_locale');var m={zh:'zh-CN','zh-TW':'zh-TW',en:'en',ko:'ko',ja:'ja'};if(m[v])document.documentElement.lang=m[v];}catch(e){}})();`,
          }}
        />
      </head>
      <body className="antialiased bg-page-glow">
        <ThemeProvider
          attribute="class"
          themes={["light", "dark"]}
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange={false}
        >
          <LanguageProvider>
            {children}
            <ThemeToaster />
            <RouteTransitionListener />
          </LanguageProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
