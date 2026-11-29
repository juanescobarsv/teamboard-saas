// Vitest (Vite) compiles `import.meta.glob`; this declares just enough of it for tsc, since `vite`
// is not a direct dependency and `vite/client` is not resolvable from here.
interface ImportMeta {
  glob<T = Record<string, unknown>>(
    pattern: string | string[],
    options?: { eager?: boolean; query?: string; import?: string },
  ): Record<string, T>;
}
