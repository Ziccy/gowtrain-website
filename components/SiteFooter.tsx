import Link from "next/link";

type SiteFooterProps = {
  showAppBadges?: boolean;
};

export default function SiteFooter({
  showAppBadges = true,
}: SiteFooterProps) {
  return (
    <footer className="border-t border-white/20 bg-[#14171A] text-white">
      <div className="mx-auto max-w-7xl px-5 py-10 sm:px-8">
        <div className="flex flex-col justify-between gap-10 border-b border-white/20 pb-10 md:flex-row md:items-start">
          
          {/* Logo, app-downloads & Trust Badge */}
          <div className="flex flex-col items-start gap-6">
            <Link
              href="/"
              aria-label="GowTrain home"
              className="inline-flex items-center gap-2"
            >
              <span className="font-display text-4xl leading-none text-[#D6FF3F]">
                GOWTRAIN
              </span>

              <span
                aria-hidden="true"
                className="mt-1 h-0 w-0 border-b-[11px] border-l-[9px] border-t-[11px] border-b-transparent border-l-[#D6FF3F] border-t-transparent"
              />
            </Link>

            {showAppBadges ? (
              <p className="max-w-xs text-sm text-[#B9BEC2]">
                De GowTrain-app is binnenkort beschikbaar voor iPhone en Android.
              </p>
            ) : null}

            {/* Betaaldienst */}
            <div className="mt-2 flex items-center gap-3 border-2 border-white/20 bg-white/5 px-4 py-2.5">
              
              <span className="font-display text-xs tracking-wider text-[#D6FF3F]">
                BETALINGEN VIA STRIPE
              </span>
            </div>
          </div>

          {/* Navigatie en socials */}
          <div className="flex flex-col items-start gap-7 md:items-end">
            <nav
              aria-label="Footer navigatie"
              className="grid grid-cols-2 gap-x-10 gap-y-4 font-display text-base sm:flex sm:flex-wrap sm:justify-end sm:gap-x-7 sm:gap-y-4 sm:text-lg"
            >
              <Link href="/#spelers" className="transition hover:text-[#D6FF3F]">
                SPELERS
              </Link>

              <Link href="/#trainers" className="transition hover:text-[#D6FF3F]">
                TRAINERS
              </Link>

              {/* 💡 NIEUW: FAQ LINK */}
              <Link href="/faq" className="transition hover:text-[#D6FF3F]">
                FAQ
              </Link>

              <Link
                href="/support"
                className="transition hover:text-[#D6FF3F]"
              >
                CONTACT
              </Link>

              <Link href="/privacy" className="transition hover:text-[#D6FF3F]">
                PRIVACY
              </Link>

              <Link href="/voorwaarden" className="transition hover:text-[#D6FF3F]">
                VOORWAARDEN
              </Link>

              <Link href="/cookies" className="transition hover:text-[#D6FF3F]">
                COOKIES
              </Link>

              <Link
                href="/support#account-verwijderen"
                className="transition hover:text-[#D6FF3F]"
              >
                ACCOUNT VERWIJDEREN
              </Link>
            </nav>

          </div>
        </div>

        <div className="flex flex-col gap-3 pt-6 text-sm text-[#8A8F94] sm:flex-row sm:items-center sm:justify-between">
          <p>
            © {new Date().getFullYear()} GowTrain. Alle rechten voorbehouden.
          </p>

          <p className="font-display tracking-wider text-xs">
            TRAINERS VINDEN. BOEKEN. GOW!
          </p>
        </div>
      </div>
    </footer>
  );
}