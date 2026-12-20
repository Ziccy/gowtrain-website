import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "E-mailadres wijzigen | Gowtrain",
  description:
    "Controleer de status van je e-mailwijziging in de Gowtrain-app.",
  robots: {
    index: false,
    follow: false,
  },
  referrer: "no-referrer",
};

export default function EmailChangeReturnLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <>{children}</>;
}