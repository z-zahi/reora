'use client'

import { useActionState } from "react";
import { incrementCounterFromForm } from "../app/actions";

export function CounterCard(): React.JSX.Element {
  const [state, formAction, isPending] = useActionState(incrementCounterFromForm, { count: 2 });

  return (
    <section className="card accent">
      <h2>Client Boundary</h2>
      <p>
        This component is bundled for the browser. The form is wired to a file-level server action with React action
        props, so it keeps working before hydration and stays client-side after hydration.
      </p>
      <form action={formAction}>
        <input type="hidden" name="step" value="1" />
        <button className="button" disabled={isPending} type="submit">
          {isPending ? "Updating..." : `Count: ${state.count}`}
        </button>
      </form>
    </section>
  );
}
