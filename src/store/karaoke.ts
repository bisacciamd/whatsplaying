/**
 * Lyrics word by word, for the `/lyrics` tile.
 *
 * About one .lrc file in five in the music folder has a time for every word (`<mm:ss.xx>`, from
 * LRCLIB). For the others the words are spread over their line by length, at the song's own pace.
 */
export interface Word {
  text: string;
  start: number;
  end: number;
}
export interface Line {
  start: number;
  end: number;
  words: Word[];
  /** The words' times are a guess: the file only times the line. */
  guessed: boolean;
}
export type Song = { lines: Line[] } | { text: string[] } | undefined;

const STAMP = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g;
const WORD = /<(\d+):(\d+(?:[.:]\d+)?)>/g;
const secs = (m: string, s: string) => Number(m) * 60 + Number(s.replace(":", "."));
/** Slowest and fastest singing believed, in seconds a letter. */
const PACE = [0.045, 0.2];

type Raw = { start: number; text: string; marks: { at: number; text: string }[] };

function readLine(body: string, start: number, early: number): Raw {
  const marks: Raw["marks"] = [];
  const found = [...body.matchAll(WORD)];
  found.forEach((m, i) => {
    const text = body.slice(m.index! + m[0].length, found[i + 1]?.index);
    marks.push({ at: secs(m[1], m[2]) - early, text });
  });
  return { start, text: body.replace(WORD, "").trim(), marks };
}

/** The song's pace: seconds a letter, from the lines that are sung without a long wait after them. */
function paceOf(raw: Raw[]): number {
  const all = raw
    .slice(0, -1)
    .map((l, i) => (l.text ? (raw[i + 1].start - l.start) / l.text.length : 0))
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  const typical = all.length ? all[Math.floor(all.length * 0.4)] : 0.085;
  return Math.min(PACE[1], Math.max(PACE[0], typical));
}

function guess(text: string, start: number, next: number, pace: number): Word[] {
  const parts = text.match(/\S+\s*/g) ?? [];
  const weight = parts.map((p) => p.trim().length + 1.5);
  const total = weight.reduce((a, b) => a + b, 0);
  const lasts = Math.min(next - start, Math.max(0.6, text.length * pace));
  let at = start;
  return parts.map((p, i) => {
    const w = { text: p, start: at, end: at + (lasts * weight[i]) / total };
    at = w.end;
    return w;
  });
}

export function build(raw: Raw[]): Line[] {
  const pace = paceOf(raw);
  const out: Line[] = [];
  raw.forEach((l, i) => {
    if (!l.text) return;
    const next = raw[i + 1]?.start ?? Infinity;
    const timed = l.marks.filter((m) => m.text.trim());
    let words: Word[];
    if (timed.length) {
      words = l.marks.flatMap((m, k) => {
        if (!m.text.trim()) return [];
        const until = l.marks[k + 1]?.at ?? Math.min(next, m.at + Math.max(0.4, m.text.trim().length * pace));
        return [{ text: m.text, start: m.at, end: Math.max(m.at + 0.05, until) }];
      });
    } else {
      words = guess(l.text, l.start, next, pace);
    }
    out.push({ start: Math.min(l.start, words[0]?.start ?? l.start), end: words[words.length - 1]?.end ?? l.start, words, guessed: !timed.length });
  });
  return out;
}

/** An .lrc file, or plain lyrics. */
export function parseLyrics(raw: string): Song {
  const early = Number(/\[offset:\s*([+-]?\d+)\]/i.exec(raw)?.[1] ?? 0) / 1000;
  const lines: Raw[] = [];
  for (const row of raw.split(/\r?\n/)) {
    const stamps = [...row.matchAll(STAMP)];
    const body = row.replace(STAMP, "");
    const first = stamps.length ? secs(stamps[0][1], stamps[0][2]) : 0;
    for (const s of stamps) {
      const at = secs(s[1], s[2]);
      // A line with several stamps is sung several times; its words are timed for the first.
      lines.push(readLine(body, at - early, early - (at - first)));
    }
  }
  if (lines.length) return { lines: build(lines.sort((a, b) => a.start - b.start)) };
  const text = raw
    .replace(/^\[[a-z#]+:.*\]\s*$/gim, "")
    .trim()
    .split(/\r?\n/);
  return text.some((t) => t.trim()) ? { text } : undefined;
}

/** Calpera's feed: [seconds, line] pairs, with [seconds, word] pairs for the lines that have them. */
export function fromFeed(f: { lines?: [number, string][]; words?: ([number, string][] | null)[]; text?: string }): Song {
  if (f.lines?.length)
    return {
      lines: build(f.lines.map(([start, text], i) => ({ start, text, marks: (f.words?.[i] ?? []).map(([at, t]) => ({ at, text: t })) }))),
    };
  return f.text ? { text: f.text.split("\n") } : undefined;
}

/** The line being sung, or the last one sung; -1 before the first. */
export function lineAt(lines: Line[], t: number): number {
  let i = -1;
  while (i + 1 < lines.length && lines[i + 1].start <= t) i++;
  return i;
}

/** How much of a word has been sung, 0 to 1. */
export const sung = (w: Word, t: number): number => Math.min(1, Math.max(0, (t - w.start) / (w.end - w.start)));

/**
 * Where the song is now, between two reports of its position.
 *
 * Plex repeats the player's last report, sent every ten seconds or so: only a changed value says
 * something, and it is always a little old, never early. So the most advanced one is kept. Calpera
 * works its position out at every request: that one is followed as it is.
 */
export class Clock {
  private base?: number;
  private last?: number;
  private frozen?: number;
  private track?: string;
  private speed = 1;

  report(track: string, position: number, now: number, how: { playing: boolean; exact: boolean; speed?: number }): void {
    const fresh = track !== this.track;
    const speed = how.speed ?? 1;
    if (speed !== this.speed && this.base !== undefined) this.base = this.base + now * (this.speed - speed);
    this.speed = speed;
    this.track = track;
    if (!how.playing) {
      this.frozen = position;
      this.last = position;
      this.base = undefined;
      return;
    }
    this.frozen = undefined;
    const says = position - now * speed;
    if (fresh || this.base === undefined) this.base = says;
    else if (how.exact) this.base = Math.abs(says - this.base) > 0.12 ? says : this.base;
    else if (position !== this.last) this.base = Math.abs(says - this.base) > 2.5 ? says : Math.max(this.base, says);
    this.last = position;
  }

  at(now: number): number | undefined {
    return this.frozen ?? (this.base === undefined ? undefined : this.base + now * this.speed);
  }
}
