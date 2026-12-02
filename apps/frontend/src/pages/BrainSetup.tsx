// /brain/setup — the GTM Brain's research (GET-1400 PR 2; the screen since GET-1418): the same screen
// as onboarding step 2 (components/brain/BrainResearch.tsx), for a workspace that skipped it or wants
// to run it again. It starts the server's research once when there has never been a run.
import { useNavigate } from "react-router-dom";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { BrainResearch } from "@/components/brain/BrainResearch";

export default function BrainSetup() {
  const navigate = useNavigate();
  useTopBarCrumbs([{ label: "Brain", href: "/brain" }, { label: "Setup" }]);
  return (
    <div className="h-full min-h-0 w-full">
      <BrainResearch onContinue={() => navigate("/brain")} continueLabel="Open the GTM Brain" />
    </div>
  );
}
