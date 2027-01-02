import { Suspense } from "react";
import type { Metadata } from "next";
import FilterGenerator from "../../components/FilterGenerator";

export const metadata: Metadata = {
  title: "Filter generator · Chords",
  description: "Design Butterworth IIR filters and generate JavaScript code for them.",
};

export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <FilterGenerator />
    </Suspense>
  );
}
