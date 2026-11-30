import type { ReactNode } from "react";

const TOKEN = /(!?)\[([^\]]*)\]\(([^)\s]*)\)/g;

/** Same-origin means a root-relative path. `//host`, `/\host`, schemes and everything else are rejected. */
export function isSameOriginHref(href: string): boolean {
  return /^\/(?![/\\])/.test(href) && !/[\u0000-\u001f]/.test(href);
}

/**
 * Renders untrusted model text. React escapes everything, so raw HTML stays literal text. Of the
 * markdown subset, only links to same-origin paths become anchors; images and other links
 * degrade to their label text, so nothing is ever fetched or navigated off-site.
 */
export function SafeText({ text }: { text: string }): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(TOKEN)) {
    const index = m.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    const bang = m[1];
    const label = m[2] ?? "";
    const href = m[3] ?? "";
    if (!bang && isSameOriginHref(href)) {
      out.push(
        <a key={key++} href={href} className="text-accent underline">
          {label}
        </a>,
      );
    } else {
      out.push(label);
    }
    last = index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}
