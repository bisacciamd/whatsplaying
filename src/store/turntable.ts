import { Lyrics, MediaPlayer, MetadataFlat } from "./media-player.type";

/**
 * The turntable, through Calpera (the app that streams it to the rooms and recognises the
 * record). Plex knows nothing about it. server.mjs passes Calpera's read-only feed on
 * under /calpera, so it works on http and https pages alike, and when the browser itself
 * cannot reach the Mac with the turntable.
 */
interface Feed {
  playing: boolean;
  release: number | null;
  artist: string | null;
  album: string | null;
  title: string | null;
  /** Seconds into the track, as heard in the rooms. */
  position: number | null;
  duration: number | null;
  cover: boolean;
  link: string | null;
  /** The turntable turns a little fast or slow: song seconds per second. */
  speed?: number;
  lines?: [number, string][];
  /** Beside `lines`: the words' own times, or null where only the line has one. */
  words?: ([number, string][] | null)[];
  text?: string;
}

export const TURNTABLE_ID = "calpera-turntable";
// Polled once a second, so a position is half a second old on average, while the default
// lyrics offset (1000 ms) is meant for Plex players, whose reported times are older.
const FRESHER_MS = 500;

export async function fetchFeed(timeoutMs = 3000): Promise<Feed | undefined> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch("/calpera/now", { signal: ctrl.signal });
    // Without Calpera set up, some servers answer any path with the app's own page.
    if (!r.ok || !r.headers.get("content-type")?.includes("json")) return undefined;
    return await r.json();
  } catch {
    return undefined;
  } finally {
    clearTimeout(t);
  }
}

export const feedCover = (f: Feed): string => (f.cover && f.release ? `/calpera/cover/${f.release}.jpg` : "");

/** Lyrics and cover reload when this changes. */
const trackNumber = (f: Feed): number =>
  [...`${f.release}|${f.title}|${f.lines ? "timed" : f.text ? "plain" : ""}`].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);

export function feedToPlayer(f: Feed): MediaPlayer {
  return {
    name: "Turntable",
    product: "Calpera",
    productVersion: "1.0",
    clientIdentifier: TURNTABLE_ID,
    protocol: "",
    address: "",
    port: 0,
    uri: "",
    token: "",
    server: { client_identifier: "", protocol: "", address: "", port: 0, uri: "" },
    state: f.playing ? "playing" : "stopped",
    shuffle: "0",
    repeat: "0",
    volume_level: 0,
    is_volume_muted: false,
    duration: (f.duration ?? 0) * 1000,
    time: Math.max(0, (f.position ?? 0) * 1000 - FRESHER_MS),
    isTurntable: true,
    metadata: {
      title: f.title ?? f.album ?? "Vinyl",
      parentTitle: f.album ?? "",
      grandparentTitle: f.artist ?? "",
      thumb: feedCover(f),
      playQueueItemID: trackNumber(f),
    } as MetadataFlat,
  };
}

/** Listed only while a record plays, like a Plex session. */
export async function getTurntable(): Promise<MediaPlayer[]> {
  const f = await fetchFeed();
  return f?.playing ? [feedToPlayer(f)] : [];
}

export async function refreshTurntable(player: MediaPlayer): Promise<MediaPlayer> {
  const f = await fetchFeed();
  return f ? feedToPlayer(f) : { ...player, state: "stopped" };
}

export async function turntableLyrics(): Promise<Lyrics | undefined> {
  const f = await fetchFeed();
  const about = { author: "", by: "", minLines: 0, provider: "Calpera" };
  const line = (text: string, startOffset: number, endOffset: number) => ({
    startOffset,
    endOffset,
    Span: text ? [{ text, startOffset, endOffset }] : [],
  });
  if (f?.lines?.length) {
    const ls = f.lines;
    return {
      ...about,
      timed: true,
      Line: ls.map(([at, text], i) => line(text, at * 1000, i + 1 < ls.length ? ls[i + 1][0] * 1000 - 1 : Infinity)),
    };
  }
  // Never "current": plain lyrics are only listed.
  if (f?.text) return { ...about, timed: false, Line: f.text.split("\n").map((l) => line(l, Infinity, Infinity)) };
  return undefined;
}
