'use server'

import { revalidateTag } from "reora/cache";

let counter = 2;

const delay = async (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export async function incrementCounter(step: number = 1): Promise<{ count: number }> {

  await delay(1000);
  counter += step;
  await revalidateTag("highlights");
  return { count: counter };
}
