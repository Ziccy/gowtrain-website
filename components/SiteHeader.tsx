"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase-browser";

export default function SiteHeader() {
  const router = useRouter();
  const pathname = usePathname();

  const [loginMenuOpen, setLoginMenuOpen] = useState(false);
  const [userRole, setUserRole] = useState<"player" | "trainer" | "admin" | null>(null);
  const [userName, setUserName] = useState<string | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [sessionError, setSessionError] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const dropdownRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const logoutBusyRef = useRef(false);

  useEffect(() => {
    if (!loginMenuOpen) return;

    function handleClickOutside(event: MouseEvent) {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setLoginMenuOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setLoginMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [loginMenuOpen]);

  useEffect(() => {
    let active = true;
    let generation = 0;
    let pending: number | undefined;
    let currentUserId: string | null = null;

    async function loadHeaderProfile(
      userId: string,
      request: number
    ): Promise<void> {
      const isCurrent = () =>
        active && request === generation;

      try {
        const { data: profile, error: profileError } =
          await supabase
            .from("profiles")
            .select("full_name, role")
            .eq("id", userId)
            .maybeSingle();

        if (!isCurrent()) return;

        if (profileError) {
          throw new Error("Profiel niet beschikbaar.");
        }

        if (profile) {
          const role = profile.role;

          if (
            role !== "admin" &&
            role !== "trainer" &&
            role !== "player"
          ) {
            throw new Error("Accountrol niet beschikbaar.");
          }

          setUserRole(role);

          setUserName(
            profile.full_name?.trim().split(/\s+/)[0] || null
          );

          return;
        }

        // Bestaande fallback uitsluitend bij ontbrekend profiel.
        const { data: trainer, error: trainerError } =
          await supabase
            .from("trainers")
            .select("name")
            .eq("user_id", userId)
            .maybeSingle();

        if (!isCurrent()) return;

        if (trainerError) {
          throw new Error("Trainerprofiel niet beschikbaar.");
        }

        if (trainer) {
          setUserRole("trainer");
          setUserName(
            trainer.name?.trim().split(/\s+/)[0] || null
          );
        } else {
          setUserRole("player");
          setUserName(null);
        }
      } catch {
        if (!isCurrent()) return;

        setUserRole(null);
        setUserName(null);

        setSessionError(
          "Je accountgegevens konden niet worden geladen. Vernieuw de pagina."
        );
      } finally {
        if (isCurrent()) {
          setLoadingSession(false);
        }
      }
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (!active) return;

        const userId = session?.user?.id ?? null;

        if (
          event === "TOKEN_REFRESHED" &&
          userId &&
          userId === currentUserId
        ) {
          return;
        }

        const request = ++generation;

        if (pending !== undefined) {
          window.clearTimeout(pending);
          pending = undefined;
        }

        const changedUser = currentUserId !== userId;
        currentUserId = userId;

        setSessionError("");

        if (!userId) {
          setSignedIn(false);
          setUserRole(null);
          setUserName(null);
          setLoadingSession(false);
          return;
        }

        setSignedIn(true);

        if (changedUser) {
          setUserRole(null);
          setUserName(null);
          setLoadingSession(true);
        }

        // Profielaanvraag buiten de Supabase-authcallback.
        pending = window.setTimeout(() => {
          pending = undefined;

          if (active && request === generation) {
            void loadHeaderProfile(userId, request);
          }
        }, 0);
      }
    );

    return () => {
      active = false;
      generation += 1;

      if (pending !== undefined) {
        window.clearTimeout(pending);
      }

      subscription.unsubscribe();
    };
  }, []);

  async function handleLogout(): Promise<void> {
    if (logoutBusyRef.current) return;

    logoutBusyRef.current = true;
    setLoggingOut(true);
    setSessionError("");
    setLoginMenuOpen(false);

    try {
      const { error } = await supabase.auth.signOut();

      if (error) {
        setSessionError(
          "Uitloggen is niet gelukt. Probeer het opnieuw."
        );

        return;
      }

      router.replace("/");
      router.refresh();
    } catch {
      setSessionError(
        "Uitloggen is niet gelukt. Controleer je verbinding."
      );
    } finally {
      logoutBusyRef.current = false;
      setLoggingOut(false);
    }
  }

  return (
    <header className="relative z-30 bg-[#14171A] border-b border-white/15">
      <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5 sm:px-8 lg:py-7">
        
        {/* LOGO */}
        <Link
          href="/"
          aria-label="GowTrain home"
          className="group inline-flex items-center gap-2"
        >
          <span className="font-display text-3xl leading-none text-[#D6FF3F] sm:text-4xl">
            GOWTRAIN
          </span>
          <span className="mt-1 h-0 w-0 border-b-[9px] border-l-[8px] border-t-[9px] border-b-transparent border-l-[#D6FF3F] border-t-transparent transition-transform duration-200 group-hover:translate-x-1 sm:border-b-[11px] sm:border-l-[9px] sm:border-t-[11px]" />
        </Link>

        {/* NAVIGATIE */}
        <nav
          aria-label="Hoofdnavigatie"
          className="hidden items-center gap-8 font-display text-lg md:flex lg:gap-10"
        >
          <Link href="/#spelers" className="transition hover:text-[#D6FF3F]">
            SPELERS
          </Link>
          <Link href="/#trainers" className="transition hover:text-[#D6FF3F]">
            TRAINERS
          </Link>
          <Link href="/trainers" className="transition hover:text-[#D6FF3F]">
            AANBOD
          </Link>
          <Link href="/#over-gowtrain" className="transition hover:text-[#D6FF3F]">
            OVER
          </Link>
        </nav>

        {/* RECHTS: DYNAMISCHE INLOGSTATUS + CTA KNOP */}
        <div className="flex items-center gap-3 sm:gap-4">
          
          {/* DESKTOP WEERGAVE */}
          <div className="hidden items-center gap-3 lg:flex">
            {!loadingSession && (
              <>
                {userRole === "admin" && (
                  <>
                    <Link
                      href="/admin"
                      className="font-display text-sm text-[#FF4B3E] transition hover:text-white"
                    >
                      ADMIN HUB
                    </Link>
                    <span className="text-[#8A8F94]">|</span>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogout()}
                      className="font-display text-sm text-[#D7D9DA] transition hover:text-[#FF4B3E]"
                    >
                      UITLOGGEN
                    </button>
                  </>
                )}

                {userRole === "player" && (
                  <>
                    <Link
                      href="/mijn-boekingen"
                      className="font-display text-sm text-[#D6FF3F] transition hover:text-white"
                    >
                      MIJN BOEKINGEN
                    </Link>
                    <span className="text-[#8A8F94]">|</span>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogout()}
                      className="font-display text-sm text-[#D7D9DA] transition hover:text-[#FF4B3E]"
                    >
                      UITLOGGEN
                    </button>
                  </>
                )}

                {userRole === "trainer" && (
                  <>
                    <Link
                      href="/trainer-dashboard"
                      className="font-display text-sm text-[#D6FF3F] transition hover:text-white"
                    >
                      DASHBOARD
                    </Link>
                    <span className="text-[#8A8F94]">|</span>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogout()}
                      className="font-display text-sm text-[#D7D9DA] transition hover:text-[#FF4B3E]"
                    >
                      UITLOGGEN
                    </button>
                  </>
                )}

                {signedIn && !userRole && (
                  <button
                    type="button"
                    disabled={loggingOut}
                    onClick={() => void handleLogout()}
                    className="font-display text-sm text-[#D7D9DA] hover:text-[#FF4B3E] disabled:opacity-50"
                  >
                    UITLOGGEN
                  </button>
                )}

                {!signedIn && (
                  <>
                    <Link
                      href="/speler-login"
                      className="font-display text-sm text-[#D7D9DA] transition hover:text-[#D6FF3F]"
                    >
                      LOGIN SPELER
                    </Link>
                    <span className="text-[#8A8F94]">|</span>
                    <Link
                      href="/trainer-login"
                      className="font-display text-sm text-[#D7D9DA] transition hover:text-[#D6FF3F]"
                    >
                      LOGIN TRAINER
                    </Link>
                  </>
                )}
              </>
            )}
          </div>

          {/* MOBIEL / TABLET DROPDOWN MENU */}
          <div className="relative lg:hidden" ref={dropdownRef}>
            <button
              ref={menuButtonRef}
              type="button"
              aria-expanded={loginMenuOpen}
              aria-controls={loginMenuOpen ? "gowtrain-mobile-menu" : undefined}
              aria-label={loginMenuOpen ? "Menu sluiten" : "Menu openen"}
              onClick={() => setLoginMenuOpen((open) => !open)}
              className="inline-flex max-w-[8.5rem] items-center gap-1 border border-white/30 bg-[#14171A] px-3 py-2 font-display text-xs text-white transition hover:border-[#D6FF3F] hover:text-[#D6FF3F] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#D6FF3F]"
            >
              <span className="truncate">
                {signedIn && userName
                  ? userName.toUpperCase()
                  : "MENU"}
              </span>
              <span aria-hidden="true">
                {loginMenuOpen ? "▲" : "▼"}
              </span>
            </button>

            {loginMenuOpen && (
              <div
                id="gowtrain-mobile-menu"
                className="absolute right-0 z-50 mt-2 max-h-[75vh] w-56 max-w-[calc(100vw-2.5rem)] overflow-y-auto border-2 border-white bg-[#14171A] p-2 shadow-[6px_6px_0_0_#FF4B3E]"
              >
                <nav
                  aria-label="Mobiele navigatie"
                  className="mb-2 border-b border-white/20 pb-2"
                >
                  <Link
                    href="/trainers"
                    onClick={() => setLoginMenuOpen(false)}
                    className="block px-3 py-3 font-display text-sm text-[#D6FF3F] hover:bg-[#D6FF3F] hover:!text-[#14171A]"
                  >
                    AANBOD
                  </Link>

                  <Link
                    href="/#spelers"
                    onClick={() => setLoginMenuOpen(false)}
                    className="block px-3 py-3 font-display text-sm text-white hover:bg-white hover:!text-[#14171A]"
                  >
                    SPELERS
                  </Link>

                  <Link
                    href="/#trainers"
                    onClick={() => setLoginMenuOpen(false)}
                    className="block px-3 py-3 font-display text-sm text-white hover:bg-white hover:!text-[#14171A]"
                  >
                    TRAINERS
                  </Link>

                  <Link
                    href="/#over-gowtrain"
                    onClick={() => setLoginMenuOpen(false)}
                    className="block px-3 py-3 font-display text-sm text-white hover:bg-white hover:!text-[#14171A]"
                  >
                    OVER GOWTRAIN
                  </Link>

                  <Link
                    href="/faq"
                    onClick={() => setLoginMenuOpen(false)}
                    className="block px-3 py-3 font-display text-sm text-white hover:bg-white hover:!text-[#14171A]"
                  >
                    FAQ
                  </Link>

                  <Link
                    href="/support"
                    onClick={() => setLoginMenuOpen(false)}
                    className="block px-3 py-3 font-display text-sm text-white hover:bg-white hover:!text-[#14171A]"
                  >
                    CONTACT
                  </Link>
                </nav>

                {loadingSession && (
                  <p
                    role="status"
                    className="px-3 py-2 text-xs text-[#B9BEC2]"
                  >
                    Account laden...
                  </p>
                )}
                {userRole === "admin" && (
                  <>
                    <Link
                      href="/admin"
                      onClick={() => setLoginMenuOpen(false)}
                      className="block px-3 py-2 font-display text-sm text-[#FF4B3E] hover:bg-[#FF4B3E] hover:!text-white"
                    >
                      ADMIN HUB
                    </Link>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogout()}
                      className="w-full text-left px-3 py-2 font-display text-sm text-white hover:bg-white hover:!text-[#14171A]"
                    >
                      UITLOGGEN
                    </button>
                  </>
                )}

                {userRole === "player" && (
                  <>
                    <Link
                      href="/mijn-boekingen"
                      onClick={() => setLoginMenuOpen(false)}
                      className="block px-3 py-2 font-display text-sm text-[#D6FF3F] hover:bg-[#D6FF3F] hover:!text-[#14171A]"
                    >
                      MIJN BOEKINGEN
                    </Link>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogout()}
                      className="w-full text-left px-3 py-2 font-display text-sm text-[#FF4B3E] hover:bg-[#FF4B3E] hover:!text-white"
                    >
                      UITLOGGEN
                    </button>
                  </>
                )}

                {userRole === "trainer" && (
                  <>
                    <Link
                      href="/trainer-dashboard"
                      onClick={() => setLoginMenuOpen(false)}
                      className="block px-3 py-2 font-display text-sm text-[#D6FF3F] hover:bg-[#D6FF3F] hover:!text-[#14171A]"
                    >
                      TRAINER DASHBOARD
                    </Link>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogout()}
                      className="w-full text-left px-3 py-2 font-display text-sm text-[#FF4B3E] hover:bg-[#FF4B3E] hover:!text-white"
                    >
                      UITLOGGEN
                    </button>
                  </>
                )}

                {!loadingSession && signedIn && !userRole && (
                  <button
                    type="button"
                    disabled={loggingOut}
                    onClick={() => void handleLogout()}
                    className="w-full px-3 py-3 text-left font-display text-sm text-[#FF4B3E] disabled:opacity-50"
                  >
                    UITLOGGEN
                  </button>
                )}

                {!loadingSession && !signedIn && (
                  <>
                    <Link
                      href="/speler-login"
                      onClick={() => setLoginMenuOpen(false)}
                      className="block px-3 py-2 font-display text-sm text-white hover:bg-[#D6FF3F] hover:!text-[#14171A]"
                    >
                      SPELER LOGIN
                    </Link>
                    <Link
                      href="/trainer-login"
                      onClick={() => setLoginMenuOpen(false)}
                      className="block px-3 py-2 font-display text-sm text-white hover:bg-[#FF4B3E] hover:!text-white"
                    >
                      TRAINER LOGIN
                    </Link>
                  </>
                )}
              </div>
            )}
          </div>

          {/* PRIMAIRE CTA KNOP (ALLEEN OP HOMEPAGE) */}
          {pathname === "/" && (
            <Link
              href="/trainers"
              className="bg-[#FF4B3E] px-4 py-2.5 font-display text-sm text-white transition hover:bg-[#D6FF3F] hover:!text-[#14171A] sm:px-5 sm:py-3"
            >
              GOW!
            </Link>
          )}
        </div>

      </div>
      {sessionError && (
        <div
          role="alert"
          className="border-t border-[#FF4B3E] bg-[#191D21] px-5 py-3 text-center text-sm text-white"
        >
          {sessionError}
        </div>
      )}
    </header>
  );
}