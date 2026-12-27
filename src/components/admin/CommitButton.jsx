import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Check, Loader2 } from "lucide-react";

/** One row's commit action: writes the reviewed change and reports its state. */
export default function CommitButton({ onCommit, label = "Commit" }) {
  const [state, setState] = useState("idle"); // idle | saving | done | error

  const commit = async () => {
    setState("saving");
    try {
      await onCommit();
      setState("done");
    } catch (_e) {
      setState("error");
    }
  };

  if (state === "done") {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-green-700">
        <Check className="w-3.5 h-3.5" aria-hidden="true" /> Committed
      </span>
    );
  }

  return (
    <Button size="sm" variant="outline" onClick={commit} disabled={state === "saving"}>
      {state === "saving" && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />}
      {state === "error" ? "Retry" : label}
    </Button>
  );
}