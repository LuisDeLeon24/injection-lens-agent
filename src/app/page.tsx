import { LensApp } from "@/components/LensApp";
import measuredRedteam from "../../docs/measured/redteam-deterministic.json";

export default function Home() {
  return (
    <LensApp
      measured={{
        generatedAt: measuredRedteam.generatedAt,
        variantCount: measuredRedteam.variantCount,
        slippedBefore: measuredRedteam.slippedBefore,
        slippedAfter: measuredRedteam.slippedAfter,
        caughtBefore: measuredRedteam.caughtBefore,
        caughtAfter: measuredRedteam.caughtAfter,
        note: measuredRedteam.note,
      }}
    />
  );
}
