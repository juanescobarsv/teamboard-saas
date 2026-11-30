export type SseFrame = {
  id?: string;
  event?: string;
  data?: string;
  retry?: string;
};

/**
 * Splits the text received so far into complete SSE frames (separated by a blank line) and the
 * unfinished remainder, to be prepended to the next chunk. Comment lines (`:`) and unknown fields
 * are ignored; multi-line `data:` is joined with `\n`.
 */
export function splitSseFrames(buffer: string): { frames: SseFrame[]; rest: string } {
  const frames: SseFrame[] = [];
  let rest = buffer.replace(/\r\n/g, "\n");
  for (let end = rest.indexOf("\n\n"); end >= 0; end = rest.indexOf("\n\n")) {
    const frame: SseFrame = {};
    for (const line of rest.slice(0, end).split("\n")) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const field = line.slice(0, colon);
      const value = line.slice(colon + 1).replace(/^ /, "");
      if (field === "data")
        frame.data = frame.data === undefined ? value : `${frame.data}\n${value}`;
      else if (field === "id" || field === "event" || field === "retry") frame[field] = value;
    }
    if (Object.keys(frame).length > 0) frames.push(frame);
    rest = rest.slice(end + 2);
  }
  return { frames, rest };
}
