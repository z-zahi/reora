'use client'

import { useState, useTransition } from "react";
import { incrementCounter } from "../app/actions";

export function CounterCard(): React.JSX.Element {
  const [count, setCount] = useState(2);
  const [isPending, startTransition] = useTransition();

  return (
    <section className="card accent">
      <h2>Client Boundary</h2>
      <p>
        This component is bundled for the browser. The button calls a file-level server action and updates local
        state with the returned value.
      </p>
      <button
        className="button"
        disabled={isPending}
        onClick={() => {
          startTransition(async () => {
            const result = await incrementCounter(1) as { count: number };
            setCount(result.count);
          });
        }}
      >
        {isPending ? "Updating..." : `Count: ${count}`}
      </button>
    </section>
  );
}
