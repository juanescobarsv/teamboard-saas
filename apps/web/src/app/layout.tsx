import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { SystemBadges } from "@/components/shell/badges";
import { ToastProvider } from "@/components/ui";
import { siteUrl } from "@/lib/site-url";
import { THEME_COOKIE, parseTheme } from "@/lib/theme";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: "TeamBoard",
  description: "Multi-tenant realtime team boards with RBAC, audit log and billing",
};

/**
 * `data-theme` is written on the server from the cookie, so there is no flash. With no cookie the
 * attribute is omitted and tokens.css follows `prefers-color-scheme`.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html
      lang="en"
      data-theme={theme}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <ToastProvider>
          <SystemBadges />
          {children}
        </ToastProvider>
      </body>
    </html>
  );
}
