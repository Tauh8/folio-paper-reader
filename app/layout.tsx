import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "青鲸研读 · 论文工作台",
  description: "管理和阅读学术文献，划词翻译，结合论文原文提问。",
  icons: { icon: "/favicon.svg" },
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
