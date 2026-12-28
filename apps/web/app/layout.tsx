import type { Metadata } from 'next';

import './globals.css';

export const metadata: Metadata = {
  title: 'Evidence QA',
  description: '循证医学文献问答（个人学习项目）',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen bg-white text-neutral-900 antialiased">{children}</body>
    </html>
  );
}
