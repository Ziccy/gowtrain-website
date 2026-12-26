"use client";

import type { FormEvent } from "react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import { supabase } from "@/lib/supabase-browser";

type PageMode = "login" | "forgot-password";
type TrainerLoginResult = "trainer" | "admin" | false;

export default function TrainerLoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<PageMode>("login");

  const [email, setEmail] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [showPassword, setShowPassword] = useState<boolean>(false);

  const [checkingSession, setCheckingSession] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);

  const [errorMessage, setErrorMessage] = useState<string>("");
  const [successMessage, setSuccessMessage] = useState<string>("");

  useEffect(() => {
    let active = true;

    async function checkExistingSession(): Promise<void> {
      try {
        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();

        if (!active) return;

        if (sessionError) {
          setErrorMessage("Je account kon niet worden gecontroleerd.");
          return;
        }

        if (!session?.user) return;

        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();

        if (!active) return;

        if (userError || !user || user.id !== session.user.id) {
          setErrorMessage("Je account kon niet worden bevestigd. Log opnieuw in.");
          return;
        }

        const { data: profile, error } = await supabase
          .from("profiles")
          .select("role")
          .eq("id", user.id)
          .maybeSingle();

        if (!active) return;

        if (error || !profile) {
          setErrorMessage("Je accountprofiel kon niet worden gecontroleerd.");
          return;
        }

        if (profile.role === "player") {
          router.replace("/mijn-boekingen");
          return;
        }

        if (profile.role === "trainer") {
          router.replace("/trainer-dashboard");
          return;
        }

        if (profile.role === "admin") {
          router.replace("/admin");
          return;
        }

        setErrorMessage("Je accountrol kon niet worden vastgesteld. Neem contact op met GowTrain.");
      } catch {
        if (active) {
          setErrorMessage("Je account kon tijdelijk niet worden gecontroleerd.");
        }
      } finally {
        if (active) setCheckingSession(false);
      }
    }

    void checkExistingSession();

    return () => {
      active = false;
    };
  }, [router]);

  function clearMessages(): void {
    setErrorMessage("");
    setSuccessMessage("");
  }

  function showError(message: string): void {
    setSuccessMessage("");
    setErrorMessage(message);
  }

  function validateEmail(): boolean {
    if (!email.trim()) {
      showError("Vul je e-mailadres in.");
      return false;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email.trim())) {
      showError("Vul een geldig e-mailadres in.");
      return false;
    }

    return true;
  }

  async function getTrainerRole(
    userId: string
  ): Promise<TrainerLoginResult> {
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .maybeSingle();

    if (profileError) {
      showError("Je profiel kon niet worden gecontroleerd.");
      return false;
    }

    if (profile?.role === "admin") return "admin";
    if (profile?.role === "trainer") return "trainer";

    if (profile?.role === "player") {
      await supabase.auth.signOut();
      showError("Dit is een speleraccount. Log in via de GowTrain app of spelerlogin.");
      return false;
    }

    /*
     * Een ontbrekend of onbekend accountprofiel niet vanuit
     * de loginpagina aanmaken of van een rol voorzien.
     * Herstel vereist afzonderlijke gecontroleerde afhandeling.
     */
    showError(
      "Je accountprofiel ontbreekt of heeft geen geldige rol. Neem contact op met GowTrain. Maak niet opnieuw hetzelfde account aan."
    );
    return false;
  }

  async function handleLogin(): Promise<void> {
    clearMessages();
    if (!validateEmail()) return;

    if (!password.trim()) {
      showError("Vul je wachtwoord in.");
      return;
    }

    setLoading(true);

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });

      if (error) {
        showError("Inloggen mislukt. Controleer je e-mailadres en wachtwoord.");
        return;
      }

      const userId = data.user?.id;
      if (!userId) {
        showError("Je account kon niet worden gevonden.");
        return;
      }

      const result = await getTrainerRole(userId);
      if (!result) return;

      if (result === "admin") {
        router.replace("/admin");
        return;
      }

      router.replace("/trainer-dashboard");
      router.refresh();
    } catch {
      showError("Inloggen lukt nu niet. Probeer het opnieuw.");
    } finally {
      setLoading(false);
    }
  }

  async function handleForgotPassword(): Promise<void> {
    clearMessages();
    if (!validateEmail()) return;

    setLoading(true);

    try {
      const redirectTo =
        typeof window !== "undefined"
          ? `${window.location.origin}/trainer-reset-wachtwoord`
          : undefined;

      const { error } = await supabase.auth.resetPasswordForEmail(
        email.trim().toLowerCase(),
        { redirectTo }
      );

      if (error) {
        showError("De resetlink kon niet worden verstuurd.");
        return;
      }

      setSuccessMessage(
        "Als er een account bestaat met dit e-mailadres, ontvang je een resetlink. Controleer ook je spammap."
      );
    } catch {
      showError("De resetlink kon niet worden verstuurd.");
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (mode === "forgot-password") {
      await handleForgotPassword();
      return;
    }

    await handleLogin();
  }

  function switchMode(nextMode: PageMode): void {
    clearMessages();
    setMode(nextMode);
    setPassword("");
  }

  if (checkingSession) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-[#14171A] px-5 text-white">
        <div className="flex flex-col items-center">
          <div className="flex items-center gap-2">
            <span className="font-display text-5xl text-[#D6FF3F] sm:text-6xl">
              GOWTRAIN
            </span>
            <span className="h-0 w-0 animate-pulse border-b-[14px] border-l-[12px] border-t-[14px] border-b-transparent border-l-[#D6FF3F] border-t-transparent" />
          </div>
          <p className="mt-4 font-display text-sm tracking-widest text-[#FF4B3E]">
            INLOGGEN CONTROLEREN...
          </p>
        </div>
      </main>
    );
  }

  const isForgotPassword = mode === "forgot-password";
  const body = isForgotPassword
    ? "Vul je e-mailadres in. We sturen je een link om je wachtwoord direct te herstellen."
    : "Beheer je beschikbaarheid, bekijk geboekte trainingen en houd je trainerprofiel up-to-date.";

  return (
    <main className="flex min-h-screen flex-col bg-[#14171A] text-white">
      {/* 💡 UNIVERSELE DYNAMISCHE SITE HEADER */}
      <SiteHeader />

      <section className="relative flex flex-1 items-center overflow-hidden py-10 sm:py-16">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-10 top-1/2 -translate-y-1/2 select-none font-display text-[18rem] leading-none text-[#D6FF3F] opacity-[0.05] sm:text-[28rem] lg:text-[38rem]"
        >
          GOW
        </div>

        <div className="relative mx-auto grid w-full max-w-7xl gap-12 px-5 sm:px-8 lg:grid-cols-[0.85fr_1.15fr] lg:gap-20">
          
          {/* LINKERKOLOM */}
          <div className="lg:self-center">
            <p className="font-display text-lg text-[#FF4B3E]">
              TRAINER PORTAL
            </p>

            <h1 className="mt-4 max-w-3xl font-display text-6xl leading-[0.83] sm:text-7xl lg:text-8xl">
              {isForgotPassword ? (
                <>
                  NIEUW<br />
                  WACHTWOORD.<br />
                  GOW!
                </>
              ) : (
                <>
                  LOG IN.<br />
                  RUN JE<br />
                  TRAINING.
                </>
              )}
            </h1>

            <p className="mt-8 max-w-md text-lg leading-relaxed text-[#D7D9DA] sm:text-xl">
              {body}
            </p>

            {!isForgotPassword && (
              <div className="mt-10 border-l-2 border-[#D6FF3F] pl-5">
                <p className="font-display text-2xl text-[#D6FF3F]">
                  JOUW AGENDA. JOUW BAAN.
                </p>
                <p className="mt-2 max-w-sm leading-relaxed text-[#B9BEC2]">
                  Stel je beschikbare tijden in en beheer je bevestigde boekingen op één plek.
                </p>
              </div>
            )}

            <div className="mt-10 hidden border-t border-white/20 pt-6 lg:block">
              <p className="font-display text-lg text-white">
                NOG GEEN TRAINERACCOUNT?
              </p>
              <p className="mt-2 text-sm leading-relaxed text-[#B9BEC2]">
                Meld je gratis aan en word na goedkeuring en activering vindbaar voor spelers in jouw regio.
              </p>
              <Link
                href="/trainer-worden"
                className="mt-4 inline-flex font-display text-base text-[#D6FF3F] transition hover:text-white"
              >
                WORD TRAINER. GOW! →
              </Link>
            </div>
          </div>

          {/* LOGIN-KAART */}
          <div className="mx-auto w-full max-w-xl border-2 border-white bg-white p-3 text-[#14171A] shadow-[10px_10px_0_0_#FF4B3E] sm:p-4">
            <div className="bg-[#14171A] p-5 sm:p-8">
              <div className="border-b border-white/20 pb-6">
                <p className="font-display text-xl text-[#D6FF3F]">
                  {isForgotPassword ? "HERSTEL JE TOEGANG." : "WELKOM TERUG."}
                </p>
                <p className="mt-2 text-sm leading-relaxed text-[#B9BEC2]">
                  {isForgotPassword
                    ? "Vul je e-mailadres in om een resetlink te ontvangen."
                    : "Log in met je GowTrain traineraccount."}
                </p>
              </div>

              {errorMessage && (
                <div
                  role="alert"
                  className="mt-6 border-2 border-[#FF4B3E] bg-[#FF4B3E] px-4 py-3 text-sm font-semibold leading-relaxed text-white"
                >
                  {errorMessage}
                </div>
              )}

              {successMessage && (
                <div
                  role="status"
                  className="mt-6 border-2 border-[#D6FF3F] bg-[#D6FF3F] px-4 py-3 text-sm font-semibold leading-relaxed text-[#14171A]"
                >
                  {successMessage}
                </div>
              )}

              <form onSubmit={handleSubmit} className="mt-7">
                <div className="space-y-5">
                  <div>
                    <label
                      htmlFor="email"
                      className="mb-2 block font-display text-base text-[#FF4B3E]"
                    >
                      E-MAILADRES
                    </label>
                    <input
                      id="email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      autoComplete="email"
                      autoCapitalize="none"
                      placeholder="jij@voorbeeld.nl"
                      className="w-full border-2 border-white/25 bg-transparent px-4 py-4 text-white outline-none transition placeholder:text-[#8A8F94] focus:border-[#D6FF3F]"
                    />
                  </div>

                  {!isForgotPassword && (
                    <div>
                      <div className="mb-2 flex items-center justify-between">
                        <label
                          htmlFor="password"
                          className="block font-display text-base text-[#FF4B3E]"
                        >
                          WACHTWOORD
                        </label>
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          className="text-xs text-[#8A8F94] hover:text-[#D6FF3F]"
                        >
                          {showPassword ? "VERBERGEN" : "TONEN"}
                        </button>
                      </div>

                      <input
                        id="password"
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="current-password"
                        placeholder="Je wachtwoord"
                        className="w-full border-2 border-white/25 bg-transparent px-4 py-4 text-white outline-none transition placeholder:text-[#8A8F94] focus:border-[#D6FF3F]"
                      />
                    </div>
                  )}
                </div>

                {!isForgotPassword ? (
                  <div className="mt-4 flex justify-between text-sm">
                    <button
                      type="button"
                      onClick={() => switchMode("forgot-password")}
                      className="font-display text-sm text-[#D6FF3F] transition hover:text-white"
                    >
                      WACHTWOORD VERGETEN?
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => switchMode("login")}
                    className="mt-4 font-display text-sm text-[#D6FF3F] transition hover:text-white"
                  >
                    ← TERUG NAAR INLOGGEN
                  </button>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="mt-8 flex w-full items-center justify-center gap-3 bg-[#FF4B3E] px-6 py-5 font-display text-xl text-white transition hover:-translate-y-1 hover:bg-[#D6FF3F] hover:text-[#14171A] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loading
                    ? isForgotPassword
                      ? "LINK VERSTUREN..."
                      : "INLOGGEN..."
                    : isForgotPassword
                    ? "STUUR RESETLINK"
                    : "LOGIN. GOW!"}

                  {!loading && <span aria-hidden="true">→</span>}
                </button>
              </form>

              {!isForgotPassword && (
                <div className="mt-8 border-t border-white/20 pt-6 text-center">
                  <p className="text-sm text-[#B9BEC2]">
                    Nog geen traineraccount bij GowTrain?
                  </p>
                  <Link
                    href="/trainer-worden"
                    className="mt-3 inline-flex font-display text-lg !text-[#D6FF3F] transition hover:text-white"
                  >
                    WORD TRAINER. GOW! →
                  </Link>
                </div>
              )}
            </div>
          </div>

        </div>
      </section>

      <SiteFooter />
    </main>
  );
}