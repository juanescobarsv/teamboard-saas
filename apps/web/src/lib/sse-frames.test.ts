import { describe, expect, it } from "vitest";
import { splitSseFrames } from "./sse-frames";

describe("splitSseFrames", () => {
  it("returns complete frames and keeps the unfinished tail", () => {
    const out = splitSseFrames('retry: 300\n\nid: 4\ndata: {"seq":4}\n\nid: 5\ndata: {"se');
    expect(out.frames).toEqual([{ retry: "300" }, { id: "4", data: '{"seq":4}' }]);
    expect(out.rest).toBe('id: 5\ndata: {"se');
  });

  it("is resumable: feeding the tail with the next chunk completes the frame", () => {
    const first = splitSseFrames("id: 1\ndata: a\n\nid: 2\ndata: ");
    const second = splitSseFrames(`${first.rest}b\n\n`);
    expect([...first.frames, ...second.frames]).toEqual([
      { id: "1", data: "a" },
      { id: "2", data: "b" },
    ]);
    expect(second.rest).toBe("");
  });

  it("reads named events, joins multi-line data and ignores comments and unknown fields", () => {
    const out = splitSseFrames(
      ": keep-alive\n\nevent: bye\ndata: {}\n\ndata: one\ndata: two\nx: y\n\n",
    );
    expect(out.frames).toEqual([{ event: "bye", data: "{}" }, { data: "one\ntwo" }]);
  });

  it("accepts CRLF line endings and a value without the optional space", () => {
    expect(splitSseFrames("id:7\r\ndata:z\r\n\r\n").frames).toEqual([{ id: "7", data: "z" }]);
  });

  it("returns nothing for an empty buffer", () => {
    expect(splitSseFrames("")).toEqual({ frames: [], rest: "" });
  });
});
