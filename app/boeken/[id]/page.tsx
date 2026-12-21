"use client";

import Image from "next/image";
import Link from "next/link";

import {
  useParams,
  useRouter,
  useSearchParams,
} from "next/navigation";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import { supabase } from "@/lib/supabase-browser";

/* -------------------------------------------------------------------------- */
/* Types                                                                       */
/* -------------------------------------------------------------------------- */

type AuthenticatedPlayer = {
  id: string;
  email: string;
  fullName: string;
};

type Trainer = {
  id: string;
  initials: string;
  name: string;
  sport: string;
  focus: string;
  city: string | null;
  province: string | null;
  image_url: string | null;
};

type VenueSummary = {
  id: string;
  name: string;
  city: string;
  address_line: string;
  postal_code: string | null;
};

type AvailabilitySlot = {
  id: string;
  starts_at: string;
  ends_at: string;
  sport: "padel" | "tennis";
  max_participants: number;
  price_cents: number;
  currency: string;
  booking_deadline_hours: number;
  venue: VenueSummary | null;
};

type BookingHold = {
  bookingId: string;
  paymentAttemptId: string;
  holdExpiresAt: string;
  totalPriceCents: number;
  currency: string;
  slot: AvailabilitySlot;
  participantCount: number;
  playerId: string;
};

type TimeOfDayFilter =
  | "all"
  | "morning"
  | "afternoon"
  | "evening";

/* -------------------------------------------------------------------------- */
/* Constantes                                                                  */
/* -------------------------------------------------------------------------- */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HOUR_MS = 60 * 60 * 1000;

const MINIMUM_BOOKING_HOURS = 2;

const FREE_CANCELLATION_HOURS = 24;

const SLOT_REFRESH_MS = 60_000;

/* -------------------------------------------------------------------------- */
/* Algemene helpers                                                            */
/* -------------------------------------------------------------------------- */

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

function isObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function validDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

function getTrainerInitials(trainer: Trainer): string {
  if (trainer.initials?.trim()) {
    return trainer.initials.trim().toUpperCase();
  }

  const parts = trainer.name
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (parts.length === 0) return "GT";

  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }

  return (
    parts[0][0] +
    parts[parts.length - 1][0]
  ).toUpperCase();
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: "Europe/Amsterdam",
    weekday: "long",
    day: "numeric",
    month: "long",
  })
    .format(new Date(value))
    .toUpperCase();
}

function formatShortDate(value: string): string {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: "Europe/Amsterdam",
    weekday: "short",
    day: "numeric",
    month: "short",
  })
    .format(new Date(value))
    .replace(/\./g, "")
    .toUpperCase();
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("nl-NL", {
    timeZone: "Europe/Amsterdam",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatEuro(
  cents: number,
  currency = "eur"
): string {
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: currency.toUpperCase(),
  }).format(cents / 100);
}

function getTrainerLocation(trainer: Trainer): string {
  if (trainer.city && trainer.province) {
    return `${trainer.city} · ${trainer.province}`;
  }

  if (trainer.city) return trainer.city;
  if (trainer.province) return trainer.province;

  return "Locatie volgt";
}

function getVenueLabel(
  venue: VenueSummary | null
): string {
  if (!venue) return "LOCATIE VOLGT";

  return `${venue.city.toUpperCase()} — ${venue.name}`;
}

function getFullVenueAddress(
  venue: VenueSummary | null
): string {
  if (!venue) return "Locatie volgt";

  const postalAndCity = [
    venue.postal_code,
    venue.city,
  ]
    .filter(Boolean)
    .join(" ");

  return [
    venue.address_line,
    postalAndCity,
  ]
    .filter(Boolean)
    .join(", ");
}

function getRedirectPath(
  trainerId: string,
  slotId?: string | null
): string {
  if (!isUuid(trainerId)) {
    return "/trainers";
  }

  if (isUuid(slotId)) {
    return `/boeken/${trainerId}?slot=${slotId}`;
  }

  return `/boeken/${trainerId}`;
}

function getAmsterdamSlotData(isoDate: string): {
  date: string;
  minutes: number;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Amsterdam",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(isoDate));

  const getPart = (
    type: Intl.DateTimeFormatPartTypes
  ): string =>
    parts.find(
      (part) => part.type === type
    )?.value ?? "00";

  return {
    date:
      `${getPart("year")}-` +
      `${getPart("month")}-` +
      `${getPart("day")}`,

    minutes:
      Number(getPart("hour")) * 60 +
      Number(getPart("minute")),
  };
}

function formatSlotTime(
  slot: AvailabilitySlot
): string {
  const startDate = getAmsterdamSlotData(
    slot.starts_at
  ).date;

  const endDate = getAmsterdamSlotData(
    slot.ends_at
  ).date;

  const nextDay = startDate !== endDate;

  return (
    `${formatTime(slot.starts_at)} – ` +
    `${formatTime(slot.ends_at)}` +
    (nextDay ? " (+1 dag)" : "")
  );
}

function getDurationMinutes(
  slot: AvailabilitySlot
): number {
  return Math.round(
    (
      Date.parse(slot.ends_at) -
      Date.parse(slot.starts_at)
    ) / 60_000
  );
}

function getBookingDeadline(
  slot: AvailabilitySlot
): number {
  return (
    Date.parse(slot.starts_at) -
    Math.max(
      MINIMUM_BOOKING_HOURS,
      slot.booking_deadline_hours
    ) * HOUR_MS
  );
}

function isBookable(
  slot: AvailabilitySlot,
  now: number
): boolean {
  return (
    isUuid(slot.id) &&
    validDate(slot.starts_at) &&
    validDate(slot.ends_at) &&
    Date.parse(slot.ends_at) >
      Date.parse(slot.starts_at) &&
    Number.isInteger(slot.booking_deadline_hours) &&
    slot.booking_deadline_hours >= 0 &&
    slot.booking_deadline_hours <= 720 &&
    Number.isInteger(slot.max_participants) &&
    slot.max_participants >= 1 &&
    slot.max_participants <= 4 &&
    Number.isSafeInteger(slot.price_cents) &&
    slot.price_cents > 0 &&
    slot.currency === "eur" &&
    ["padel", "tennis"].includes(slot.sport) &&
    getBookingDeadline(slot) > now
  );
}

function isFreeCancellationExpired(
  slot: AvailabilitySlot,
  now: number
): boolean {
  return (
    Date.parse(slot.starts_at) -
      FREE_CANCELLATION_HOURS * HOUR_MS <=
    now
  );
}

function formatRemainingTime(
  expiresAt: string,
  now: number
): string {
  const remainingSeconds = Math.max(
    0,
    Math.ceil(
      (Date.parse(expiresAt) - now) / 1000
    )
  );

  const minutes = Math.floor(
    remainingSeconds / 60
  );

  const seconds = remainingSeconds % 60;

  return (
    `${String(minutes).padStart(2, "0")}:` +
    String(seconds).padStart(2, "0")
  );
}

function slotMatchesFilters(
  slot: AvailabilitySlot,
  startDate: string,
  endDate: string,
  timeOfDayFilter: TimeOfDayFilter
): boolean {
  const { date, minutes } = getAmsterdamSlotData(
    slot.starts_at
  );

  if (startDate && date < startDate) return false;
  if (endDate && date > endDate) return false;

  if (timeOfDayFilter === "morning") {
    return minutes >= 7 * 60 && minutes < 12 * 60;
  }

  if (timeOfDayFilter === "afternoon") {
    return minutes >= 12 * 60 && minutes < 17 * 60;
  }

  if (timeOfDayFilter === "evening") {
    return minutes >= 17 * 60 && minutes < 24 * 60;
  }

  return true;
}

function getBookingErrorMessage(
  message: string
): string {
  const normalized = message.toLowerCase();

  if (
    normalized.includes("boekingsdeadline") ||
    normalized.includes("al gestart")
  ) {
    return "De boekingsdeadline voor deze training is verstreken. Kies een ander moment.";
  }

  if (
    normalized.includes("niet beschikbaar") ||
    normalized.includes("ondertussen") ||
    normalized.includes("tijdslot bestaat niet")
  ) {
    return "Dit trainingsmoment is niet meer beschikbaar. Kies een ander moment.";
  }

  if (
    normalized.includes("aantal spelers") ||
    normalized.includes("maximaal")
  ) {
    return "Controleer het aantal spelers voor deze training.";
  }

  if (normalized.includes("e-mailadres")) {
    return "Controleer of je e-mailadres is bevestigd.";
  }

  if (
    normalized.includes("speleraccount") ||
    normalized.includes("ingelogd")
  ) {
    return "Log opnieuw in met je speleraccount.";
  }

  if (normalized.includes("trainer")) {
    return "Deze trainer is momenteel niet beschikbaar voor nieuwe reserveringen.";
  }

  return "De reservering kon niet worden bevestigd. Controleer je boekingen voordat je opnieuw reserveert.";
}

/* -------------------------------------------------------------------------- */
/* Boekingspagina                                                              */
/* -------------------------------------------------------------------------- */

function BoekenContent() {
  const params = useParams<{ id: string }>();

  const searchParams = useSearchParams();
  const router = useRouter();

  const trainerId = (
    Array.isArray(params.id)
      ? params.id[0]
      : params.id
  )?.toLowerCase() ?? "";

  const requestedSlotId =
    searchParams.get("slot")?.toLowerCase() ?? null;

  const [player, setPlayer] =
    useState<AuthenticatedPlayer | null>(null);

  const [trainer, setTrainer] =
    useState<Trainer | null>(null);

  const [slots, setSlots] =
    useState<AvailabilitySlot[]>([]);

  const [selectedStartDate, setSelectedStartDate] =
    useState("");

  const [selectedEndDate, setSelectedEndDate] =
    useState("");

  const [timeOfDayFilter, setTimeOfDayFilter] =
    useState<TimeOfDayFilter>("all");

  const [selectedSlotId, setSelectedSlotId] =
    useState("");

  const [participantCount, setParticipantCount] =
    useState(1);

  const [bookingHold, setBookingHold] =
    useState<BookingHold | null>(null);

  const [loading, setLoading] = useState(true);

  const [booking, setBooking] = useState(false);

  const [openingCheckout, setOpeningCheckout] =
    useState(false);

  const [uncertainBooking, setUncertainBooking] =
    useState(false);

  const [
    cancellationAcknowledged,
    setCancellationAcknowledged,
  ] = useState(false);

  const [errorMessage, setErrorMessage] =
    useState("");

  const [refreshMessage, setRefreshMessage] =
    useState("");

  const [now, setNow] = useState(() => Date.now());

  const bookingBusyRef = useRef(false);
  const checkoutBusyRef = useRef(false);

  const pageGenerationRef = useRef(0);
  const slotRequestRef = useRef(0);

  const authenticatedPlayerRef =
    useRef<string | null>(null);

  const holdRef = useRef<BookingHold | null>(null);

  /* ------------------------------------------------------------------------ */
  /* Navigatie                                                                */
  /* ------------------------------------------------------------------------ */

  const redirectToPlayerLogin = useCallback(() => {
    const redirectPath = getRedirectPath(
      trainerId,
      requestedSlotId
    );

    router.replace(
      `/speler-login?redirectTo=${encodeURIComponent(
        redirectPath
      )}`
    );
  }, [requestedSlotId, router, trainerId]);

  /* ------------------------------------------------------------------------ */
  /* Beschikbare trainingen ophalen                                            */
  /* ------------------------------------------------------------------------ */

  const loadSlots = useCallback(
    async (
      selectedTrainerId: string,
      initialLoad: boolean
    ): Promise<void> => {
      const requestNumber = ++slotRequestRef.current;

      const minBookingTime = new Date(
        Date.now() +
          MINIMUM_BOOKING_HOURS * HOUR_MS
      ).toISOString();

      const { data, error } = await supabase
        .from("availability_slots")
        .select(`
          id,
          starts_at,
          ends_at,
          sport,
          max_participants,
          price_cents,
          currency,
          booking_deadline_hours,

          venue:venues!availability_slots_location_id_fkey (
            id,
            name,
            city,
            address_line,
            postal_code
          )
        `)
        .eq("trainer_id", selectedTrainerId)
        .eq("status", "available")
        .is("package_id", null)
        .gt("starts_at", minBookingTime)
        .order("starts_at", {
          ascending: true,
        });

      if (
        requestNumber !== slotRequestRef.current ||
        holdRef.current
      ) {
        return;
      }

      if (error) {
        if (initialLoad) {
          setSlots([]);
          setSelectedSlotId("");

          setErrorMessage(
            "De beschikbare trainingen konden niet worden geladen."
          );
        } else {
          setRefreshMessage(
            "De beschikbaarheid kon niet worden vernieuwd. Controleer je verbinding."
          );
        }

        return;
      }

      const checkedAt = Date.now();

      const availableSlots = (
        (data ?? []) as unknown as AvailabilitySlot[]
      ).filter((slot) =>
        isBookable(slot, checkedAt)
      );

      setNow(checkedAt);
      setSlots(availableSlots);
      setRefreshMessage("");

      if (initialLoad) {
        if (requestedSlotId) {
          const requestedSlot = availableSlots.find(
            (slot) => slot.id === requestedSlotId
          );

          if (requestedSlot) {
            setSelectedSlotId(requestedSlot.id);
          } else {
            setSelectedSlotId("");

            setRefreshMessage(
              "Het gekozen trainingsmoment is niet meer beschikbaar. Kies een ander moment."
            );
          }
        } else {
          setSelectedSlotId(
            availableSlots[0]?.id ?? ""
          );
        }

        setParticipantCount(1);
        setCancellationAcknowledged(false);

        return;
      }

      setSelectedSlotId((current) =>
        availableSlots.some(
          (slot) => slot.id === current
        )
          ? current
          : ""
      );
    },
    [requestedSlotId]
  );

  /* ------------------------------------------------------------------------ */
  /* Pagina initialiseren                                                      */
  /* ------------------------------------------------------------------------ */

  useEffect(() => {
    const generation = ++pageGenerationRef.current;

    let active = true;

    const isCurrent = () =>
      active &&
      generation === pageGenerationRef.current;

    async function initialize(): Promise<void> {
      setLoading(true);
      setPlayer(null);
      setTrainer(null);
      setSlots([]);
      setSelectedSlotId("");
      setParticipantCount(1);
      setBookingHold(null);
      setBooking(false);
      setOpeningCheckout(false);
      setUncertainBooking(false);
      setCancellationAcknowledged(false);
      setErrorMessage("");
      setRefreshMessage("");

      holdRef.current = null;
      authenticatedPlayerRef.current = null;

      bookingBusyRef.current = false;
      checkoutBusyRef.current = false;

      if (!isUuid(trainerId)) {
        setErrorMessage(
          "Deze trainer kon niet worden gevonden."
        );

        setLoading(false);
        return;
      }

      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();

        if (!isCurrent()) return;

        if (!session?.user) {
          redirectToPlayerLogin();
          return;
        }

        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();

        if (!isCurrent()) return;

        if (userError || !user || !user.email) {
          setErrorMessage(
            "Je account kon niet worden gecontroleerd. Log opnieuw in of probeer het later opnieuw."
          );

          return;
        }

        const { data: profile, error: profileError } =
          await supabase
            .from("profiles")
            .select("full_name, role")
            .eq("id", user.id)
            .maybeSingle();

        if (!isCurrent()) return;

        if (profileError || !profile) {
          setErrorMessage(
            "Je profiel kon niet worden geladen. Probeer het later opnieuw."
          );

          return;
        }

        if (profile.role !== "player") {
          if (profile.role === "trainer") {
            router.replace("/trainer-dashboard");
          } else {
            redirectToPlayerLogin();
          }

          return;
        }

        authenticatedPlayerRef.current = user.id;

        setPlayer({
          id: user.id,
          email: user.email,
          fullName:
            profile.full_name?.trim() ||
            user.email.split("@")[0],
        });

        const {
          data: trainerData,
          error: trainerError,
        } = await supabase
          .from("trainers")
          .select(`
            id,
            initials,
            name,
            sport,
            focus,
            city,
            province,
            image_url
          `)
          .eq("id", trainerId)
          .eq("is_active", true)
          .eq("approval_status", "approved")
          .maybeSingle();

        if (!isCurrent()) return;

        if (trainerError || !trainerData) {
          setErrorMessage(
            "Deze trainer is niet gevonden of niet beschikbaar."
          );

          return;
        }

        setTrainer(trainerData as Trainer);

        await loadSlots(trainerId, true);
      } catch {
        if (!isCurrent()) return;

        setErrorMessage(
          "De boekingspagina kon niet worden geladen. Controleer je verbinding."
        );
      } finally {
        if (isCurrent()) {
          setLoading(false);
        }
      }
    }

    void initialize();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (!isCurrent()) return;

        const currentPlayerId =
          authenticatedPlayerRef.current;

        if (
          event === "SIGNED_OUT" ||
          (
            currentPlayerId &&
            session?.user.id !== currentPlayerId
          )
        ) {
          pageGenerationRef.current += 1;
          slotRequestRef.current += 1;

          authenticatedPlayerRef.current = null;
          holdRef.current = null;

          setPlayer(null);
          setBookingHold(null);
          setSlots([]);
          setTrainer(null);

          redirectToPlayerLogin();
        }
      }
    );

    return () => {
      active = false;

      pageGenerationRef.current += 1;
      slotRequestRef.current += 1;

      subscription.unsubscribe();
    };
  }, [
    trainerId,
    loadSlots,
    redirectToPlayerLogin,
    router,
  ]);

  /* ------------------------------------------------------------------------ */
  /* Automatisch vernieuwen                                                    */
  /* ------------------------------------------------------------------------ */

  useEffect(() => {
    if (!trainer || !player || bookingHold) {
      return;
    }

    const refresh = () => {
      if (
        document.visibilityState !== "visible" ||
        bookingBusyRef.current ||
        holdRef.current
      ) {
        return;
      }

      setNow(Date.now());

      void loadSlots(trainer.id, false).catch(() => {
        setRefreshMessage(
          "De beschikbaarheid kon niet worden vernieuwd."
        );
      });
    };

    const timer = window.setInterval(
      refresh,
      SLOT_REFRESH_MS
    );

    document.addEventListener(
      "visibilitychange",
      refresh
    );

    return () => {
      window.clearInterval(timer);

      document.removeEventListener(
        "visibilitychange",
        refresh
      );
    };
  }, [bookingHold, loadSlots, player, trainer]);

  /* ------------------------------------------------------------------------ */
  /* Actuele zichtbare tijdsgrenzen                                             */
  /* ------------------------------------------------------------------------ */

  useEffect(() => {
    if (!player) return;

    const updateClock = () => {
      setNow(Date.now());
    };

    const timer = window.setInterval(
      updateClock,
      bookingHold ? 1000 : 15_000
    );

    document.addEventListener(
      "visibilitychange",
      updateClock
    );

    return () => {
      window.clearInterval(timer);

      document.removeEventListener(
        "visibilitychange",
        updateClock
      );
    };
  }, [bookingHold, player]);

  /* ------------------------------------------------------------------------ */
  /* Filters en selectie                                                       */
  /* ------------------------------------------------------------------------ */

  const availableSlots = useMemo(
    () => slots.filter((slot) => isBookable(slot, now)),
    [slots, now]
  );

  const filteredSlots = useMemo(
    () =>
      availableSlots.filter((slot) =>
        slotMatchesFilters(
          slot,
          selectedStartDate,
          selectedEndDate,
          timeOfDayFilter
        )
      ),
    [
      availableSlots,
      selectedStartDate,
      selectedEndDate,
      timeOfDayFilter,
    ]
  );

  const selectedSlot = useMemo(
    () =>
      filteredSlots.find(
        (slot) => slot.id === selectedSlotId
      ) ?? null,
    [filteredSlots, selectedSlotId]
  );

  const participantOptions = useMemo(
    () =>
      Array.from(
        {
          length: selectedSlot?.max_participants ?? 1,
        },
        (_, index) => index + 1
      ),
    [selectedSlot]
  );

  const hasActiveFilters =
    selectedStartDate !== "" ||
    selectedEndDate !== "" ||
    timeOfDayFilter !== "all";

  const cancellationExpired =
    selectedSlot !== null &&
    isFreeCancellationExpired(selectedSlot, now);

  const holdExpired =
    bookingHold !== null &&
    Date.parse(bookingHold.holdExpiresAt) <= now;

  const holdCancellationExpired =
    bookingHold !== null &&
    isFreeCancellationExpired(
      bookingHold.slot,
      now
    );

  function clearSelection(): void {
    setSelectedSlotId("");
    setParticipantCount(1);
    setCancellationAcknowledged(false);
    setErrorMessage("");
  }

  function clearFilters(): void {
    setSelectedStartDate("");
    setSelectedEndDate("");
    setTimeOfDayFilter("all");

    clearSelection();
  }

  function handleStartDateChange(value: string): void {
    setSelectedStartDate(value);

    if (
      selectedEndDate &&
      value &&
      selectedEndDate < value
    ) {
      setSelectedEndDate(value);
    }

    clearSelection();
  }

  function handleEndDateChange(value: string): void {
    setSelectedEndDate(value);

    if (
      selectedStartDate &&
      value &&
      value < selectedStartDate
    ) {
      setSelectedStartDate(value);
    }

    clearSelection();
  }

  function selectSlot(slot: AvailabilitySlot): void {
    if (
      bookingBusyRef.current ||
      holdRef.current ||
      uncertainBooking
    ) {
      return;
    }

    setErrorMessage("");
    setSelectedSlotId(slot.id);
    setCancellationAcknowledged(false);

    setParticipantCount((current) =>
      current > slot.max_participants
        ? 1
        : current
    );
  }

  /* ------------------------------------------------------------------------ */
  /* Reservering aanmaken                                                      */
  /* ------------------------------------------------------------------------ */

  async function handleBooking(): Promise<void> {
    if (
      bookingBusyRef.current ||
      holdRef.current ||
      uncertainBooking
    ) {
      return;
    }

    setErrorMessage("");

    if (!player) {
      redirectToPlayerLogin();
      return;
    }

    if (!trainer || !selectedSlot) {
      setErrorMessage(
        "Kies eerst een beschikbaar trainingsmoment."
      );

      return;
    }

    if (!isBookable(selectedSlot, Date.now())) {
      setNow(Date.now());

      setErrorMessage(
        "De boekingsdeadline is verstreken. Kies een ander moment."
      );

      return;
    }

    if (
      !Number.isInteger(participantCount) ||
      participantCount < 1 ||
      participantCount > selectedSlot.max_participants ||
      participantCount > 4
    ) {
      setErrorMessage(
        "Kies een geldig aantal spelers."
      );

      return;
    }

    if (
      isFreeCancellationExpired(
        selectedSlot,
        Date.now()
      ) &&
      !cancellationAcknowledged
    ) {
      setNow(Date.now());

      setErrorMessage(
        "Bevestig dat kosteloos annuleren niet meer mogelijk is."
      );

      return;
    }

    const selected = selectedSlot;
    const selectedParticipants = participantCount;

    const expectedPlayerId = player.id;
    const generation = pageGenerationRef.current;

    bookingBusyRef.current = true;
    setBooking(true);

    let reservationRequested = false;

    try {
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (generation !== pageGenerationRef.current) {
        return;
      }

      if (
        userError ||
        !user ||
        user.id !== expectedPlayerId ||
        authenticatedPlayerRef.current !== expectedPlayerId
      ) {
        setErrorMessage(
          "Je account kon niet worden bevestigd. Log opnieuw in."
        );

        return;
      }

      /*
       * Laatste controle op gewijzigde prijs,
       * deelnemerscapaciteit en beschikbaarheid.
       */

      const {
        data: currentSlot,
        error: slotError,
      } = await supabase
        .from("availability_slots")
        .select(`
          id,
          trainer_id,
          status,
          starts_at,
          ends_at,
          sport,
          location_id,
          max_participants,
          price_cents,
          currency,
          booking_deadline_hours,
          package_id
        `)
        .eq("id", selected.id)
        .eq("trainer_id", trainer.id)
        .maybeSingle();

      if (generation !== pageGenerationRef.current) {
        return;
      }

      if (slotError) {
        setErrorMessage(
          "De beschikbaarheid kon niet worden gecontroleerd. Probeer het opnieuw."
        );

        return;
      }

      const slotChanged =
        !currentSlot ||
        currentSlot.status !== "available" ||
        currentSlot.package_id !== null ||
        currentSlot.price_cents !== selected.price_cents ||
        currentSlot.currency !== selected.currency ||
        currentSlot.sport !== selected.sport ||
        currentSlot.max_participants !==
          selected.max_participants ||
        currentSlot.booking_deadline_hours !==
          selected.booking_deadline_hours ||
        currentSlot.location_id !==
          (selected.venue?.id ?? null) ||
        Date.parse(currentSlot.starts_at) !==
          Date.parse(selected.starts_at) ||
        Date.parse(currentSlot.ends_at) !==
          Date.parse(selected.ends_at);

      if (slotChanged) {
        clearSelection();

        setErrorMessage(
          "Dit trainingsmoment is ondertussen gewijzigd of gereserveerd. Controleer het actuele aanbod."
        );

        await loadSlots(trainer.id, false);
        return;
      }

      if (!isBookable(selected, Date.now())) {
        setNow(Date.now());

        setErrorMessage(
          "De boekingsdeadline is inmiddels verstreken."
        );

        return;
      }

      if (
        isFreeCancellationExpired(
          selected,
          Date.now()
        ) &&
        !cancellationAcknowledged
      ) {
        setNow(Date.now());

        setErrorMessage(
          "De kosteloze annuleringstermijn is inmiddels verstreken. Bevestig dit voordat je reserveert."
        );

        return;
      }

      /*
       * LIVE-001 / LIVE-017
       *
       * Boeking, tijdslot en Embedded-betaalpoging
       * worden gezamenlijk geregistreerd.
       */

      reservationRequested = true;

      const { data, error } = await supabase.rpc(
        "create_single_lesson_payment_hold",
        {
          p_slot_id: selected.id,
          p_participant_count: selectedParticipants,
          p_player_name: player.fullName,
          p_channel: "embedded",
        }
      );

      if (
        generation !== pageGenerationRef.current ||
        authenticatedPlayerRef.current !== expectedPlayerId
      ) {
        return;
      }

      if (error) {
        /*
         * Alleen expliciete database-afwijzingen
         * als definitief mislukt behandelen.
         */

        const confirmedRejection = [
          "22023",
          "23505",
          "23514",
          "42501",
          "55000",
          "55P03",
          "P0001",
        ].includes(error.code);

        if (!confirmedRejection) {
          setUncertainBooking(true);

          setErrorMessage(
            "De uitkomst van je reservering kon niet worden bevestigd. Controleer eerst Mijn boekingen. Maak niet direct een nieuwe reservering."
          );

          return;
        }

        reservationRequested = false;

        setErrorMessage(
          getBookingErrorMessage(error.message)
        );

        await loadSlots(trainer.id, false);

        return;
      }

      /*
       * De nieuwe RPC retourneert één JSON-object.
       */

      const result: unknown = data;

      if (
        !isObject(result) ||
        !isUuid(result.booking_id) ||
        !isUuid(result.payment_attempt_id) ||
        result.payment_channel !== "embedded" ||
        result.trainer_id !== trainer.id ||
        !validDate(result.hold_expires_at) ||
        typeof result.total_price_cents !== "number" ||
        !Number.isSafeInteger(result.total_price_cents) ||
        result.total_price_cents <= 0 ||
        result.currency !== "eur"
      ) {
        setUncertainBooking(true);

        setErrorMessage(
          "De reservering is mogelijk aangemaakt, maar kon niet volledig worden bevestigd. Controleer Mijn boekingen."
        );

        return;
      }

      const hold: BookingHold = {
        bookingId: result.booking_id,
        paymentAttemptId: result.payment_attempt_id,
        holdExpiresAt: result.hold_expires_at,
        totalPriceCents: result.total_price_cents,
        currency: result.currency,
        slot: selected,
        participantCount: selectedParticipants,
        playerId: expectedPlayerId,
      };

      holdRef.current = hold;
      slotRequestRef.current += 1;

      setBookingHold(hold);
      setNow(Date.now());
      setRefreshMessage("");
      setSelectedSlotId("");

      setSlots((current) =>
        current.filter(
          (slot) => slot.id !== selected.id
        )
      );

      if (
        hold.totalPriceCents !== selected.price_cents
      ) {
        setUncertainBooking(true);

        setErrorMessage(
          "Het gereserveerde bedrag wijkt af van het eerder getoonde bedrag. Start geen betaling en controleer je reservering."
        );

        return;
      }

      window.scrollTo({
        top: 0,
        behavior: "smooth",
      });
    } catch {
      if (generation !== pageGenerationRef.current) {
        return;
      }

      if (reservationRequested) {
        setUncertainBooking(true);

        setErrorMessage(
          "De verbinding is onderbroken tijdens het reserveren. Controleer eerst Mijn boekingen voordat je opnieuw reserveert."
        );
      } else {
        setErrorMessage(
          "De reservering kon niet worden voorbereid. Controleer je internetverbinding."
        );
      }
    } finally {
      if (generation === pageGenerationRef.current) {
        bookingBusyRef.current = false;
        setBooking(false);
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Betaalpagina openen                                                       */
  /* ------------------------------------------------------------------------ */

  async function handleCheckout(): Promise<void> {
    if (
      checkoutBusyRef.current ||
      !bookingHold ||
      uncertainBooking
    ) {
      return;
    }

    if (
      Date.parse(bookingHold.holdExpiresAt) <= Date.now()
    ) {
      setNow(Date.now());

      setErrorMessage(
        "De betaaltermijn is verstreken. Controleer je boekingen."
      );

      return;
    }

    if (
      isFreeCancellationExpired(
        bookingHold.slot,
        Date.now()
      ) &&
      !cancellationAcknowledged
    ) {
      setNow(Date.now());

      setErrorMessage(
        "Bevestig eerst dat kosteloos annuleren niet meer mogelijk is."
      );

      return;
    }

    const generation = pageGenerationRef.current;

    checkoutBusyRef.current = true;
    setOpeningCheckout(true);
    setErrorMessage("");

    try {
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();

      if (generation !== pageGenerationRef.current) {
        return;
      }

      if (
        error ||
        !user ||
        user.id !== bookingHold.playerId ||
        authenticatedPlayerRef.current !==
          bookingHold.playerId
      ) {
        setErrorMessage(
          "Je account kon niet worden bevestigd. Open Mijn boekingen nadat je opnieuw bent ingelogd."
        );

        return;
      }

      if (
        Date.parse(bookingHold.holdExpiresAt) <=
        Date.now()
      ) {
        setNow(Date.now());

        setErrorMessage(
          "De betaaltermijn is inmiddels verstreken. Controleer Mijn boekingen."
        );

        return;
      }

      router.push(
        `/boeken/checkout?bookingId=${encodeURIComponent(
          bookingHold.bookingId
        )}`
      );
    } catch {
      setErrorMessage(
        "De betaalpagina kon niet worden geopend. Je reservering blijft zichtbaar. Controleer je verbinding."
      );
    } finally {
      if (generation === pageGenerationRef.current) {
        checkoutBusyRef.current = false;
        setOpeningCheckout(false);
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Laden en niet-beschikbare trainer                                         */
  /* ------------------------------------------------------------------------ */

  if (loading) {
    return <BoekenFallback />;
  }

  if (!trainer || !player) {
    return (
      <main className="flex min-h-screen flex-col bg-[#14171A] text-white">
        <SiteHeader />

        <section className="flex flex-1 items-center justify-center px-5 py-16">
          <div className="w-full max-w-xl border-2 border-white bg-white p-3 text-[#14171A] shadow-[10px_10px_0_0_#FF4B3E]">
            <div className="bg-[#14171A] p-6 text-white sm:p-8">
              <p className="font-display text-lg text-[#FF4B3E]">
                BOEKING NIET BESCHIKBAAR
              </p>

              <h1 className="mt-4 font-display text-4xl leading-tight sm:text-5xl">
                DEZE MATCH IS EVEN WEG.
              </h1>

              <p className="mt-6 text-lg leading-relaxed text-[#B9BEC2]">
                {errorMessage ||
                  "Deze trainer is momenteel niet beschikbaar."}
              </p>

              <Link
                href="/trainers"
                className="mt-8 inline-flex bg-[#FF4B3E] px-6 py-4 font-display text-lg text-white transition hover:bg-[#D6FF3F] hover:text-[#14171A]"
              >
                NAAR ALLE TRAINERS →
              </Link>
            </div>
          </div>
        </section>

        <SiteFooter />
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col bg-[#14171A] text-white">
      <SiteHeader />

      <section className="relative flex-1 overflow-hidden py-10 sm:py-14">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-20 select-none font-display text-[17rem] leading-none text-[#D6FF3F] opacity-[0.04] sm:text-[26rem] lg:text-[34rem]"
        >
          GOW
        </div>

        <div className="relative mx-auto max-w-7xl px-5 sm:px-8">
          {/* Hoofdtitel */}

          <div className="flex flex-col justify-between gap-6 border-b-2 border-white/20 pb-8 lg:flex-row lg:items-end">
            <div>
              <p className="font-display text-lg text-[#FF4B3E]">
                {bookingHold
                  ? "JOUW RESERVERING"
                  : "BOEK JE TRAINING"}
              </p>

              <h1 className="mt-2 font-display text-4xl leading-tight text-white sm:text-5xl lg:text-6xl">
                {bookingHold
                  ? holdExpired
                    ? "CONTROLEER JE BOEKING."
                    : "JE MOMENT STAAT KLAAR. GOW!"
                  : "KIES JE MOMENT. GOW!"}
              </h1>

              <p className="mt-3 max-w-2xl text-base leading-relaxed text-[#D7D9DA]">
                {bookingHold
                  ? `Controleer je reservering bij ${trainer.name}.`
                  : `Kies een beschikbaar moment bij ${trainer.name}. Na reservering houden we dit moment 30 minuten voor je vast.`}
              </p>
            </div>

            {/* Trainer */}

            <div className="flex items-center gap-3 border-2 border-white bg-white p-3 text-[#14171A] shadow-[6px_6px_0_0_#FF4B3E]">
              <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-[#14171A] bg-[#D6FF3F]">
                {trainer.image_url ? (
                  <Image
                    src={trainer.image_url}
                    alt={trainer.name}
                    width={48}
                    height={48}
                    unoptimized
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span className="font-display text-lg">
                    {getTrainerInitials(trainer)}
                  </span>
                )}
              </div>

              <div>
                <p className="font-display text-xl leading-none">
                  {trainer.name}
                </p>

                <p className="mt-1 text-xs text-[#53595E]">
                  {trainer.sport} · {getTrainerLocation(trainer)}
                </p>
              </div>
            </div>
          </div>

          {/* Meldingen */}

          {errorMessage && (
            <div
              role="alert"
              className="mt-8 border-2 border-[#FF4B3E] bg-[#FF4B3E] px-5 py-4 font-semibold text-white"
            >
              {errorMessage}
            </div>
          )}

          {refreshMessage && !bookingHold && (
            <div
              role="status"
              className="mt-6 border border-[#D6FF3F] px-5 py-4 text-sm text-[#D6FF3F]"
            >
              {refreshMessage}
            </div>
          )}

          {uncertainBooking && !bookingHold && (
            <div className="mt-8 border-2 border-[#D6FF3F] p-6">
              <p className="font-display text-2xl text-[#D6FF3F]">
                CONTROLEER JE RESERVERING.
              </p>

              <p className="mt-3 max-w-xl text-sm leading-relaxed text-[#D7D9DA]">
                Mogelijk is je trainingsmoment al gereserveerd.
                Controleer eerst je boekingen om een dubbele
                aanvraag te voorkomen.
              </p>

              <Link
                href="/mijn-boekingen"
                className="mt-5 inline-flex bg-[#D6FF3F] px-6 py-4 font-display text-lg !text-[#14171A]"
              >
                MIJN BOEKINGEN →
              </Link>
            </div>
          )}

          {/* Tijdelijke reservering */}

          {bookingHold && (
            <section className="mt-8 border-2 border-[#D6FF3F] bg-[#D6FF3F] p-5 text-[#14171A] shadow-[8px_8px_0_0_#FF4B3E] sm:p-7">
              <p className="font-display text-3xl">
                {holdExpired
                  ? "BETAALTERMIJN VERSTREKEN"
                  : "MOMENT GERESERVEERD!"}
              </p>

              <p className="mt-2 max-w-3xl font-semibold leading-relaxed">
                {holdExpired
                  ? "De reserveringstermijn is verstreken. Controleer de actuele status via Mijn boekingen."
                  : "Je training is tijdelijk gereserveerd. De boeking is pas definitief na bevestiging van je betaling."}
              </p>

              <div className="mt-6 border-y-2 border-[#14171A]/20 py-5">
                <p className="font-display text-xs text-[#14171A]/70">
                  JOUW GERESERVEERDE TRAINING
                </p>

                <div className="mt-3 grid gap-5 sm:grid-cols-2">
                  <div>
                    <p className="font-display text-[11px] text-[#14171A]/65">
                      TRAINER
                    </p>

                    <p className="mt-1 font-display text-2xl">
                      {trainer.name}
                    </p>

                    <p className="mt-1 text-sm font-semibold">
                      {bookingHold.slot.sport.toUpperCase()}
                      {" · "}
                      {bookingHold.participantCount}
                      {" "}
                      {bookingHold.participantCount === 1
                        ? "SPELER"
                        : "SPELERS"}
                    </p>
                  </div>

                  <div>
                    <p className="font-display text-[11px] text-[#14171A]/65">
                      MOMENT
                    </p>

                    <p className="mt-1 font-display text-2xl">
                      {formatDate(bookingHold.slot.starts_at)}
                    </p>

                    <p className="mt-1 text-sm font-semibold">
                      {formatSlotTime(bookingHold.slot)}
                      {" · "}
                      {getDurationMinutes(bookingHold.slot)} min.
                    </p>
                  </div>

                  <div className="sm:col-span-2">
                    <p className="font-display text-[11px] text-[#14171A]/65">
                      LOCATIE
                    </p>

                    <p className="mt-1 font-display text-xl">
                      {getVenueLabel(bookingHold.slot.venue)}
                    </p>

                    <p className="mt-1 text-sm font-semibold">
                      {getFullVenueAddress(
                        bookingHold.slot.venue
                      )}
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-5 border-b-2 border-[#14171A]/20 pb-5">
                <p className="font-display text-xs">
                  TOTAALBEDRAG
                </p>

                <p className="mt-1 font-display text-4xl">
                  {formatEuro(
                    bookingHold.totalPriceCents,
                    bookingHold.currency
                  )}
                </p>

                <p className="mt-1 text-sm font-semibold">
                  Voor de volledige groep, inclusief baanhuur.
                </p>

                {bookingHold.participantCount > 1 && (
                  <p className="mt-1 text-sm">
                    Circa{" "}
                    {formatEuro(
                      bookingHold.totalPriceCents /
                        bookingHold.participantCount,
                      bookingHold.currency
                    )}{" "}
                    per speler. Jij betaalt het volledige bedrag.
                  </p>
                )}

                {!holdExpired && (
                  <div className="mt-5 inline-block bg-[#14171A] px-5 py-3 text-white">
                    <p className="font-display text-xs">
                      RESTERENDE BETAALTIJD
                    </p>

                    <p className="mt-1 font-display text-3xl tabular-nums text-[#D6FF3F]">
                      {formatRemainingTime(
                        bookingHold.holdExpiresAt,
                        now
                      )}
                    </p>

                    <p className="mt-1 text-xs text-[#D7D9DA]">
                      Tot {formatTime(bookingHold.holdExpiresAt)} uur
                    </p>
                  </div>
                )}
              </div>

              {holdCancellationExpired && !holdExpired && (
                <div className="mt-5 border-2 border-[#14171A] p-4">
                  <p className="font-display text-lg">
                    LET OP: ANNULERINGSVOORWAARDEN
                  </p>

                  <p className="mt-2 text-sm font-semibold">
                    De termijn voor kosteloos annuleren is
                    verstreken. Na betaling kun je deze
                    training niet meer kosteloos annuleren.
                  </p>

                  <label className="mt-3 flex cursor-pointer items-start gap-3 text-sm font-semibold">
                    <input
                      type="checkbox"
                      checked={cancellationAcknowledged}
                      onChange={(event) =>
                        setCancellationAcknowledged(
                          event.target.checked
                        )
                      }
                      className="mt-0.5 h-5 w-5 shrink-0 accent-[#14171A]"
                    />

                    <span>
                      Ik begrijp dat kosteloos annuleren niet
                      meer mogelijk is.
                    </span>
                  </label>
                </div>
              )}

              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                {!holdExpired && !uncertainBooking && (
                  <button
                    type="button"
                    onClick={() => void handleCheckout()}
                    disabled={
                      openingCheckout ||
                      (
                        holdCancellationExpired &&
                        !cancellationAcknowledged
                      )
                    }
                    className="inline-flex items-center justify-center bg-[#14171A] px-6 py-4 font-display text-lg !text-white transition hover:bg-white hover:!text-[#14171A] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {openingCheckout
                      ? "BETAALPAGINA OPENEN..."
                      : "BETAAL NU. GOW! →"}
                  </button>
                )}

                <Link
                  href="/mijn-boekingen"
                  className="inline-flex items-center justify-center border-2 border-[#14171A] px-5 py-4 font-display text-base !text-[#14171A] transition hover:bg-[#14171A] hover:!text-white"
                >
                  MIJN BOEKINGEN
                </Link>

                <Link
                  href={`/trainers/${trainer.id}`}
                  className="inline-flex items-center justify-center px-5 py-4 font-display text-base !text-[#14171A] underline"
                >
                  TERUG NAAR TRAINER
                </Link>
              </div>
            </section>
          )}

          {/* Beschikbaar aanbod */}

          {!bookingHold && !uncertainBooking && (
            <div className="mt-10 grid gap-10 lg:grid-cols-[1.1fr_0.9fr] lg:items-start">
              <section>
                <p className="font-display text-lg text-[#FF4B3E]">
                  STAP 1 / 2
                </p>

                <h2 className="mt-1 font-display text-3xl text-white sm:text-4xl">
                  KIES JE MOMENT.
                </h2>

                {(availableSlots.length > 0 ||
                  hasActiveFilters) && (
                  <div className="mt-4 border-2 border-white bg-[#14171A] p-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor="booking-start-date"
                          className="shrink-0 font-display text-xs text-[#D6FF3F]"
                        >
                          VAN:
                        </label>

                        <input
                          id="booking-start-date"
                          type="date"
                          disabled={booking}
                          value={selectedStartDate}
                          max={selectedEndDate || undefined}
                          onChange={(event) =>
                            handleStartDateChange(
                              event.target.value
                            )
                          }
                          className="w-full border border-white/30 bg-[#14171A] px-3 py-2 font-display text-xs text-white outline-none focus:border-[#D6FF3F] [color-scheme:dark]"
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <label
                          htmlFor="booking-end-date"
                          className="shrink-0 font-display text-xs text-[#D6FF3F]"
                        >
                          TOT:
                        </label>

                        <input
                          id="booking-end-date"
                          type="date"
                          disabled={booking}
                          value={selectedEndDate}
                          min={selectedStartDate || undefined}
                          onChange={(event) =>
                            handleEndDateChange(
                              event.target.value
                            )
                          }
                          className="w-full border border-white/30 bg-[#14171A] px-3 py-2 font-display text-xs text-white outline-none focus:border-[#D6FF3F] [color-scheme:dark]"
                        />
                      </div>

                      <div className="flex items-center gap-2 sm:col-span-2">
                        <label
                          htmlFor="booking-daypart"
                          className="shrink-0 font-display text-xs text-[#D6FF3F]"
                        >
                          DAGDEEL:
                        </label>

                        <select
                          id="booking-daypart"
                          disabled={booking}
                          value={timeOfDayFilter}
                          onChange={(event) => {
                            setTimeOfDayFilter(
                              event.target.value as TimeOfDayFilter
                            );

                            clearSelection();
                          }}
                          className="w-full border border-white/30 bg-[#14171A] px-3 py-2 font-display text-xs text-white outline-none focus:border-[#D6FF3F]"
                        >
                          <option value="all">
                            ALLE DAGDELEN
                          </option>

                          <option value="morning">
                            OCHTEND (07:00 - 12:00)
                          </option>

                          <option value="afternoon">
                            MIDDAG (12:00 - 17:00)
                          </option>

                          <option value="evening">
                            AVOND (17:00 - 00:00)
                          </option>
                        </select>
                      </div>
                    </div>

                    {hasActiveFilters && (
                      <button
                        type="button"
                        disabled={booking}
                        onClick={clearFilters}
                        className="mt-4 font-display text-xs text-[#D6FF3F] transition hover:text-white"
                      >
                        × WIS FILTERS
                      </button>
                    )}
                  </div>
                )}

                {filteredSlots.length > 0 ? (
                  <div className="mt-5 space-y-3">
                    {filteredSlots.map((slot) => {
                      const isSelected =
                        selectedSlotId === slot.id;

                      return (
                        <button
                          key={slot.id}
                          type="button"
                          disabled={booking}
                          aria-pressed={isSelected}
                          onClick={() => selectSlot(slot)}
                          className={`w-full select-none border-2 p-3 text-left transition disabled:cursor-wait ${
                            isSelected
                              ? "border-[#D6FF3F] bg-[#D6FF3F] text-[#14171A] shadow-[6px_6px_0_0_#FF4B3E]"
                              : "border-white bg-white text-[#14171A] hover:-translate-y-0.5 hover:border-[#D6FF3F]"
                          }`}
                        >
                          <div className="bg-[#14171A] p-4 text-white">
                            <div className="flex items-start justify-between gap-4">
                              <div>
                                <span className="bg-[#D6FF3F] px-2.5 py-1 font-display text-xs text-[#14171A]">
                                  {formatShortDate(slot.starts_at)}
                                </span>

                                <p className="mt-3 font-display text-2xl sm:text-3xl">
                                  {formatSlotTime(slot)}
                                </p>

                                <p className="mt-1 text-xs text-[#B9BEC2]">
                                  {getDurationMinutes(slot)} minuten
                                </p>
                              </div>

                              <div className="shrink-0 text-right">
                                <p className="font-display text-xl text-[#D6FF3F] sm:text-2xl">
                                  {formatEuro(
                                    slot.price_cents,
                                    slot.currency
                                  )}
                                </p>

                                <p className="mt-1 font-display text-[10px] text-[#B9BEC2]">
                                  INCL. BAANHUUR
                                </p>
                              </div>
                            </div>

                            <div className="mt-4 grid gap-3 border-t border-white/20 pt-3 sm:grid-cols-2">
                              <div>
                                <p className="font-display text-[10px] text-[#B9BEC2]">
                                  SPORT
                                </p>

                                <p className="mt-1 font-display text-xs">
                                  {slot.sport.toUpperCase()}
                                  {" · "}Max. {slot.max_participants}
                                  {" "}
                                  {slot.max_participants === 1
                                    ? "speler"
                                    : "spelers"}
                                </p>
                              </div>

                              <div>
                                <p className="font-display text-[10px] text-[#B9BEC2]">
                                  LOCATIE
                                </p>

                                <p className="mt-1 font-display text-xs">
                                  {getVenueLabel(slot.venue)}
                                </p>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between px-2 pt-2">
                            <span className="font-display text-xs">
                              {isSelected
                                ? "✓ MOMENT GEKOZEN"
                                : "SELECTEER DIT MOMENT"}
                            </span>

                            <span className="font-display text-base">
                              →
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="mt-5 border-2 border-white bg-[#14171A] p-6 text-center">
                    <p className="font-display text-2xl text-[#D6FF3F]">
                      GEEN MOMENTEN GEVONDEN.
                    </p>

                    <p className="mt-2 text-sm text-[#B9BEC2]">
                      {hasActiveFilters
                        ? "Er zijn geen trainingen die passen binnen je gekozen filters."
                        : "Deze trainer heeft momenteel geen beschikbare trainingen."}
                    </p>

                    <button
                      type="button"
                      disabled={booking}
                      onClick={() => {
                        void loadSlots(
                          trainer.id,
                          false
                        ).catch(() => {
                          setRefreshMessage(
                            "Het aanbod kon niet worden vernieuwd."
                          );
                        });
                      }}
                      className="mt-5 font-display text-sm text-[#D6FF3F]"
                    >
                      ↻ VERNIEUW AANBOD
                    </button>
                  </div>
                )}
              </section>

              {/* Samenvatting */}

              <section className="lg:sticky lg:top-8">
                <p className="font-display text-lg text-[#FF4B3E]">
                  STAP 2 / 2
                </p>

                <h2 className="mt-1 font-display text-3xl sm:text-4xl">
                  JOUW TRAINING.
                </h2>

                <div className="mt-4 border-2 border-white bg-white p-3 text-[#14171A] shadow-[8px_8px_0_0_#FF4B3E]">
                  <div className="bg-[#14171A] p-5 text-white sm:p-6">
                    {selectedSlot ? (
                      <div className="border-l-2 border-[#D6FF3F] pl-4">
                        <p className="font-display text-xs text-[#D6FF3F]">
                          GEKOZEN MOMENT
                        </p>

                        <p className="mt-1 font-display text-xl">
                          {formatDate(selectedSlot.starts_at)}
                        </p>

                        <p className="mt-1 text-sm text-[#D7D9DA]">
                          {formatSlotTime(selectedSlot)}
                          {" · "}
                          {getDurationMinutes(selectedSlot)} min.
                        </p>

                        <p className="mt-3 font-display text-3xl text-[#D6FF3F]">
                          {formatEuro(
                            selectedSlot.price_cents,
                            selectedSlot.currency
                          )}
                        </p>

                        <p className="mt-1 text-xs text-[#B9BEC2]">
                          Totaalprijs inclusief training en baanhuur.
                        </p>

                        {participantCount > 1 &&
                          participantCount <=
                            selectedSlot.max_participants && (
                            <p className="mt-2 text-sm font-semibold text-white">
                              Circa{" "}
                              {formatEuro(
                                selectedSlot.price_cents /
                                  participantCount,
                                selectedSlot.currency
                              )}{" "}
                              per speler.
                            </p>
                          )}
                      </div>
                    ) : (
                      <div className="border-l-2 border-[#FF4B3E] pl-4">
                        <p className="font-display text-xs text-[#FF4B3E]">
                          KIES EERST EEN MOMENT
                        </p>

                        <p className="mt-2 text-sm text-[#B9BEC2]">
                          Selecteer een beschikbare training om
                          verder te gaan.
                        </p>
                      </div>
                    )}

                    <div className="mt-5 border-y border-white/20 py-4">
                      <p className="font-display text-xs text-[#FF4B3E]">
                        AANTAL SPELERS
                      </p>

                      <p className="mt-1 text-xs leading-relaxed text-[#B9BEC2]">
                        Jij reserveert het volledige trainingsmoment
                        en betaalt voor de hele groep.
                      </p>

                      <div className="mt-3 flex flex-wrap gap-2">
                        {participantOptions.map((count) => (
                          <button
                            key={count}
                            type="button"
                            aria-pressed={
                              participantCount === count
                            }
                            disabled={!selectedSlot || booking}
                            onClick={() => {
                              setParticipantCount(count);
                              setErrorMessage("");
                            }}
                            className={`border-2 px-4 py-2 font-display text-xs transition disabled:opacity-40 ${
                              participantCount === count
                                ? "border-[#D6FF3F] bg-[#D6FF3F] text-[#14171A]"
                                : "border-white/30 text-white hover:border-white"
                            }`}
                          >
                            {count}{" "}
                            {count === 1 ? "SPELER" : "SPELERS"}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="mt-4">
                      <p className="font-display text-xs text-[#FF4B3E]">
                        SPELER
                      </p>

                      <p className="mt-1 font-display text-lg">
                        {player.fullName}
                      </p>

                      <p className="break-all text-xs text-[#B9BEC2]">
                        {player.email}
                      </p>
                    </div>

                    {selectedSlot?.venue && (
                      <div className="mt-4 border-t border-white/20 pt-4">
                        <p className="font-display text-xs text-[#FF4B3E]">
                          LOCATIE
                        </p>

                        <p className="mt-1 font-display text-sm">
                          {getVenueLabel(selectedSlot.venue)}
                        </p>

                        <p className="mt-1 text-xs text-[#B9BEC2]">
                          {getFullVenueAddress(
                            selectedSlot.venue
                          )}
                        </p>
                      </div>
                    )}

                    {selectedSlot && (
                      <div className="mt-5 border-t border-white/20 pt-4">
                        <p className="font-display text-xs text-[#FF4B3E]">
                          ANNULEREN
                        </p>

                        {cancellationExpired ? (
                          <div className="mt-3 border-2 border-[#FF4B3E] p-4">
                            <p className="font-display text-sm text-[#FF4B3E]">
                              LET OP!
                            </p>

                            <p className="mt-2 text-sm leading-relaxed">
                              Deze training begint binnen 24 uur.
                              Kosteloos annuleren is niet meer
                              mogelijk.
                            </p>

                            <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm">
                              <input
                                type="checkbox"
                                disabled={booking}
                                checked={
                                  cancellationAcknowledged
                                }
                                onChange={(event) =>
                                  setCancellationAcknowledged(
                                    event.target.checked
                                  )
                                }
                                className="mt-0.5 h-5 w-5 shrink-0 accent-[#D6FF3F]"
                              />

                              <span>
                                Ik begrijp dat ik deze training
                                niet meer kosteloos kan annuleren.
                              </span>
                            </label>
                          </div>
                        ) : (
                          <p className="mt-2 text-xs leading-relaxed text-[#B9BEC2]">
                            Kosteloos annuleren kan tot 24 uur
                            vóór aanvang van de training.
                          </p>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleBooking()}
                      disabled={
                        booking ||
                        !selectedSlot ||
                        participantCount < 1 ||
                        participantCount >
                          (selectedSlot?.max_participants ?? 0) ||
                        (
                          cancellationExpired &&
                          !cancellationAcknowledged
                        )
                      }
                      className="mt-6 flex w-full items-center justify-center gap-2 bg-[#FF4B3E] px-6 py-4 font-display text-lg text-white transition hover:bg-[#D6FF3F] hover:!text-[#14171A] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {booking
                        ? "RESERVEREN..."
                        : "RESERVEER MOMENT. GOW! →"}
                    </button>

                    <p className="mt-3 text-center text-xs leading-relaxed text-[#B9BEC2]">
                      Na reservering houden we dit moment
                      30 minuten voor je vast om te betalen.
                    </p>

                    <p className="mt-3 text-center text-xs leading-relaxed text-[#B9BEC2]">
                      Bekijk onze{" "}
                      <Link
                        href="/voorwaarden"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#D6FF3F] underline"
                      >
                        algemene voorwaarden
                      </Link>
                      .
                    </p>
                  </div>
                </div>
              </section>
            </div>
          )}
        </div>
      </section>

      <SiteFooter />
    </main>
  );
}

/* -------------------------------------------------------------------------- */
/* Laden                                                                       */
/* -------------------------------------------------------------------------- */

function BoekenFallback() {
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
          MOMENTEN LADEN...
        </p>
      </div>
    </main>
  );
}

export default function BoekenPage() {
  return (
    <Suspense fallback={<BoekenFallback />}>
      <BoekenContent />
    </Suspense>
  );
}