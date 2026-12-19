import Link from "next/link";
import { LOCALES, type Locale } from "@/lib/constants";
import { localePath, LOCALE_LABELS } from "@/lib/locale-path";
import { cn } from "@/lib/utils";

export function QrLanguageSwitcher({
  locale,
  path,
}: {
  locale: Locale;
  path: "/gate" | "/reception";
}) {
  return (
    <nav
      aria-label="Language"
      className="flex flex-wrap items-center justify-center gap-2 pt-2"
    >
      {LOCALES.map((code) => (
        <Link
          key={code}
          href={localePath(code, path)}
          hrefLang={code}
          className={cn(
            "rounded-md border px-2.5 py-1 text-xs font-medium",
            code === locale
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border text-muted-foreground hover:bg-muted"
          )}
        >
          {LOCALE_LABELS[code]}
        </Link>
      ))}
    </nav>
  );
}
