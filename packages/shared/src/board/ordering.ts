import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

/** Fractional position strictly between `a` and `b` (null = open end). Requires a < b when both set. */
export function keyBetween(a: string | null, b: string | null): string {
  return generateKeyBetween(a, b);
}

/** `n` ascending keys strictly between `a` and `b`. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  return generateNKeysBetween(a, b, n);
}
