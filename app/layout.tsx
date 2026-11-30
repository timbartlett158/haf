import type { Metadata } from 'next';
import { Plus_Jakarta_Sans, Public_Sans, JetBrains_Mono } from 'next/font/google';
import { SpeedInsights } from '@vercel/speed-insights/next';
import './globals.css';

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-display',
  display: 'swap',
});

const publicSans = Public_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'HAF-Lab — Heimdall, ADB & Fastboot Engineering Workstation',
  description:
    'Linux engineering companion for heimdall, adb, and fastboot featuring automated ROM flashing, PIT/GPT partition analysis, boot.img & kernel defconfig patching, and real-time AI diagnostics.',
  openGraph: {
    title: 'HAF-Lab — Heimdall, ADB & Fastboot Engineering Workstation',
    description:
      'Linux engineering companion for heimdall, adb, and fastboot featuring automated ROM flashing, PIT/GPT partition analysis, boot.img & kernel defconfig patching, and real-time AI diagnostics.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'HAF-Lab — Heimdall, ADB & Fastboot Engineering Workstation',
    description:
      'Linux engineering companion for heimdall, adb, and fastboot featuring automated ROM flashing, PIT/GPT partition analysis, boot.img & kernel defconfig patching, and real-time AI diagnostics.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`dark ${plusJakartaSans.variable} ${publicSans.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <body
        className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100 antialiased selection:bg-sky-500/20"
        suppressHydrationWarning
      >
        {children}
        <SpeedInsights />
      </body>
    </html>
  );
}
