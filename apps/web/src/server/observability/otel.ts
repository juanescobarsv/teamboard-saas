import { SpanStatusCode, trace, type Attributes, type Span } from "@opentelemetry/api";

const tracer = () => trace.getTracer("teamboard");

/**
 * Runs `fn` inside a span. Without a registered SDK `@opentelemetry/api` hands out no-op spans,
 * so nothing is exported and nothing can fail. Never put prompts or task text in attributes.
 */
export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return tracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (e) {
      recordFailure(span, e);
      throw e;
    } finally {
      span.end();
    }
  });
}

/** Like `withSpan` for an async iterable: the span covers the whole stream. */
export async function* withStreamSpan<T>(
  name: string,
  attributes: Attributes,
  make: (span: Span) => AsyncIterable<T>,
): AsyncGenerator<T> {
  const span = tracer().startSpan(name, { attributes });
  try {
    yield* make(span);
  } catch (e) {
    recordFailure(span, e);
    throw e;
  } finally {
    span.end();
  }
}

function recordFailure(span: Span, e: unknown): void {
  const code = (e as { code?: unknown } | null)?.code;
  span.setStatus({ code: SpanStatusCode.ERROR });
  // Error class and code only; messages could echo input.
  span.setAttribute("error.type", e instanceof Error ? e.name : "unknown");
  if (typeof code === "string") span.setAttribute("error.code", code);
}
