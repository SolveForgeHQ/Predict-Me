"use client";

import { Clock } from "lucide-react";

interface Props {
  feature?: string;
}

export default function StellarComingSoon({ feature }: Props) {
  return (
    <div
      className="rounded-2xl p-8 flex flex-col items-center text-center gap-3"
      style={{ background: "#161B26", border: "1px solid #1E2435" }}
    >
      <div
        className="w-11 h-11 rounded-full flex items-center justify-center"
        style={{ backgroundColor: "rgba(0, 208, 132, 0.12)", border: "1px solid rgba(0, 208, 132, 0.25)" }}
      >
        <Clock size={20} color="#00D084" strokeWidth={1.8} />
      </div>
      <p className="text-base font-semibold" style={{ color: "#F2F4F7" }}>
        Coming soon for Stellar
      </p>
      <p className="text-xs max-w-xs leading-relaxed" style={{ color: "#8B93A7" }}>
        {feature
          ? `${feature} indexing for Stellar Testnet is coming soon.`
          : "Backend indexing for Stellar Testnet is coming soon."}
      </p>
    </div>
  );
}
