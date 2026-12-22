import type { Metadata } from "next";
import "./globals.css";
import "./desk/workspace.css";
import "./desk/studio.css";
import "./desk/research.css";
import "./desk/folio.css";
import "./desk/reading.css";
import "./desk/filing.css";
import "./desk/library-views.css";
export const metadata: Metadata = {
  title: "Folio · 论文工作台",
  description: "管理和阅读学术文献，划词翻译，结合论文原文提问。",
  icons: {
    icon: { url: "/favicon.svg?brand=folio", type: "image/svg+xml", sizes: "any" },
  },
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
