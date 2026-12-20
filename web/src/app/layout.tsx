import '@fontsource-variable/inter';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import './globals.css';

export const metadata: Metadata = { title: { default: 'InsureCore', template: '%s · InsureCore' }, description: 'Policies, underwriting and claims in one place (synthetic demo data).' };
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body className="font-sans text-slate-900 antialiased"><Providers>{children}</Providers></body></html>;
}
