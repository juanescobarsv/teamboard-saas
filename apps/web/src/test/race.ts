/** Runs `fn(i)` for i in 0..n-1 concurrently and settles all of them; never short-circuits. */
export async function raceN<T>(
  n: number,
  fn: (index: number) => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  return Promise.allSettled(Array.from({ length: n }, (_, i) => fn(i)));
}

export const fulfilled = <T>(rs: PromiseSettledResult<T>[]): T[] =>
  rs.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));

export const rejected = (rs: PromiseSettledResult<unknown>[]): unknown[] =>
  rs.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
