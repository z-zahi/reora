'use server'

import type React from "react";
import { revalidateTag } from "reora/cache";

let counter = 2;

const delay = async (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export async function incrementCounter(step: number = 1): Promise<{ count: number }> {
  await delay(1000);
  counter += step;
  await revalidateTag("highlights");
  return { count: counter };
}

export async function incrementCounterFromForm(
  _previousState: { count: number },
  formData: FormData,
): Promise<{ count: number }> {
  const rawStep = formData.get("step");
  const step = typeof rawStep === "string" ? Number(rawStep) : 1;
  return incrementCounter(Number.isFinite(step) ? step : 1);
}
