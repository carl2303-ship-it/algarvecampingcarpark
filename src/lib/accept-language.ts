import { DEFAULT_LOCALE, isLocale, type Locale } from "@/lib/constants";

/**
 * Pick a site locale from an Accept-Language header.
 * Unsupported languages (e.g. nl, it) fall back to English on QR pages,
 * because most gate visitors are not Portuguese speakers.
 */
export function localeFromAcceptLanguage(
  header: string | null | undefined,
  fallback: Locale = "en"
): Locale {
  if (!header?.trim()) return fallback;

  const ranked = header
    .split(",")
    .map((part) => {
      const [tagRaw, ...params] = part.trim().split(";");
      const tag = tagRaw.trim().toLowerCase();
      const qParam = params.find((param) => param.trim().startsWith("q="));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return { tag, q: Number.isFinite(q) ? q : 0 };
    })
    .filter((entry) => entry.tag && entry.q > 0)
    .sort((a, b) => b.q - a.q);

  for (const { tag } of ranked) {
    const primary = tag.split("-")[0] ?? "";
    if (isLocale(primary)) return primary;
  }

  return fallback;
}

export function qrLandingLocaleRedirect(
  pathname: string,
  acceptLanguage: string | null | undefined
): string | null {
  if (pathname !== "/gate" && pathname !== "/reception") return null;
  const locale = localeFromAcceptLanguage(acceptLanguage);
  if (locale === DEFAULT_LOCALE) return null;
  return `/${locale}${pathname}`;
}
