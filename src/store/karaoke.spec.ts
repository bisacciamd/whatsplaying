import { Clock, fromFeed, lineAt, parseLyrics, sung } from "./karaoke";

const lines = (raw: string) => {
  const s = parseLyrics(raw);
  if (!s || !("lines" in s)) throw new Error("not timed");
  return s.lines;
};

describe("Lyrics word by word", () => {
  it("uses the words' own times", () => {
    const [l] = lines("[01:07.84]<01:07.84>Hey, <01:08.19>ah-<01:08.60>na <01:09.08>\n[01:10.70]Next line");
    expect(l.guessed).toBe(false);
    expect(l.words.map((w) => w.text)).toEqual(["Hey, ", "ah-", "na "]);
    expect(l.words[1].start).toBeCloseTo(68.19);
    expect(l.words[2].end).toBeCloseTo(69.08);
  });

  it("spreads words over a line that only has one time", () => {
    const [a, b] = lines("[00:10.00]one three\n[00:12.00]four words are here\n[00:14.00]\n[00:40.00]last");
    expect(a.guessed).toBe(true);
    expect(a.words[0].start).toBe(10);
    expect(a.words[1].end).toBeLessThanOrEqual(12);
    expect(a.words[1].end - a.words[1].start).toBeGreaterThan(a.words[0].end - a.words[0].start);
    expect(b.words).toHaveLength(4);
    expect(b.end).toBeLessThanOrEqual(14);
  });

  it("does not stretch a line over a solo", () => {
    const l = lines("[00:01.00]some words sung\n[00:03.00]some words sung\n[00:05.00]some words sung\n[01:30.00]end");
    expect(l[2].end).toBeLessThan(9);
  });

  it("repeats a line with several stamps, and minds the offset", () => {
    const l = lines("[offset:500]\n[00:10.00][00:20.00]<00:10.00>again <00:11.00>");
    expect(l.map((x) => x.start)).toEqual([9.5, 19.5]);
    expect(l[1].words[0].start).toBeCloseTo(19.5);
  });

  it("tells plain lyrics from none", () => {
    expect(parseLyrics("[ar:x]\na\n\nb")).toEqual({ text: ["a", "", "b"] });
    expect(parseLyrics(" \n")).toBeUndefined();
  });

  it("reads Calpera's feed, with and without word times", () => {
    const s = fromFeed({ lines: [[1, "a b"], [3, "c"]], words: [[[1, "a "], [1.5, "b"], [2, ""]], null] });
    if (!s || !("lines" in s)) throw new Error();
    expect(s.lines[0].words.map((w) => [w.start, w.end])).toEqual([[1, 1.5], [1.5, 2]]);
    expect(s.lines[1].guessed).toBe(true);
    expect(fromFeed({})).toBeUndefined();
  });

  it("finds the line and the part of the word", () => {
    const l = lines("[00:10.00]a\n[00:20.00]b");
    expect([5, 10, 15, 25].map((t) => lineAt(l, t))).toEqual([-1, 0, 0, 1]);
    expect(sung({ text: "", start: 1, end: 3 }, 2)).toBe(0.5);
  });
});

describe("The clock between reports", () => {
  const plex = { playing: true, exact: false };
  it("runs on while Plex repeats an old position", () => {
    const c = new Clock();
    c.report("a", 10, 100, plex);
    c.report("a", 10, 105, plex);
    expect(c.at(106)).toBeCloseTo(16);
  });
  it("keeps the freshest report, follows a seek, and starts again with another song", () => {
    const c = new Clock();
    c.report("a", 10, 100, plex);
    c.report("a", 20.8, 110, plex);
    expect(c.at(110)).toBeCloseTo(20.8);
    c.report("a", 30.1, 120, plex); // seen late
    expect(c.at(120)).toBeCloseTo(30.8);
    c.report("a", 90, 121, plex);
    expect(c.at(122)).toBeCloseTo(91);
    c.report("b", 0, 130, plex);
    expect(c.at(131)).toBeCloseTo(1);
  });
  it("stands still when paused and goes on from there", () => {
    const c = new Clock();
    c.report("a", 10, 100, plex);
    c.report("a", 12, 103, { playing: false, exact: false });
    expect(c.at(200)).toBe(12);
    c.report("a", 12, 200, plex);
    expect(c.at(201)).toBeCloseTo(13);
  });
  it("runs at the turntable's speed", () => {
    const c = new Clock();
    c.report("a", 10, 100, { playing: true, exact: true, speed: 1.03 });
    expect(c.at(110)).toBeCloseTo(20.3);
    c.report("a", 20.35, 110, { playing: true, exact: true, speed: 1.03 });
    expect(c.at(110)).toBeCloseTo(20.3); // within the jitter
    c.report("a", 21, 110, { playing: true, exact: true, speed: 1.03 });
    expect(c.at(110)).toBeCloseTo(21);
  });
});
