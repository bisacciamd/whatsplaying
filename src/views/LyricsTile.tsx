import { FunctionComponent, useEffect, useMemo, useRef, useState } from "react";
import { useMediaPlayerStore, useUserStore } from "../store/store";
import { buildThumb, fetchSessions } from "../store/sessions";
import { feedCover, fetchFeed } from "../store/turntable";
import { Clock, fromFeed, lineAt, parseLyrics, Song, sung } from "../store/karaoke";
import "./LyricsTile.css";

/**
 * `/lyrics`: the lyrics of what is playing, word by word, for a dashboard tile beside `/cover`.
 * It follows the same source as the cover: a record on the turntable first, then Plex.
 *
 * `?offset=300` shows the words 300 ms earlier (negative: later).
 */
const POLL_MS = 1000;
const IDLE_MS = 4000;

interface Now {
  id: string;
  title: string;
  artist: string;
  thumb: string;
  duration: number;
  playing: boolean;
}

const seconds = () => performance.now() / 1000;
const lead = Number(new URLSearchParams(window.location.search).get("offset") ?? 0) / 1000 || 0;

export const LyricsTile: FunctionComponent = () => {
  const { plexToken } = useUserStore((s) => s.configuration);
  const { serverPlayer, getServerPlayer } = useMediaPlayerStore((s) => s);
  const server = serverPlayer?.server;
  const clock = useRef(new Clock());
  const [now, setNow] = useState<Now | undefined>();
  const [song, setSong] = useState<Song>();
  const [listening, setListening] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (plexToken && !serverPlayer) getServerPlayer();
  }, [plexToken, serverPlayer, getServerPlayer]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let had = "";

    const show = (n: Now | undefined) => {
      setNow((old) => (old && n && old.id === n.id && old.playing === n.playing && old.thumb === n.thumb ? old : n));
    };

    const look = async (): Promise<number> => {
      const asked = seconds();
      const f = await fetchFeed();
      if (!alive) return 0;
      const heard = (asked + seconds()) / 2;
      setListening(!!f?.playing && !f.title);
      if (f?.playing && feedCover(f)) {
        const id = `lp|${f.release}|${f.title}`;
        if (f.title && f.position != null) clock.current.report(id, f.position, heard, { playing: true, exact: true, speed: f.speed });
        // The lyrics come with every answer, but only a new song, or lyrics found later, are news.
        const version = `${id}|${f.lines?.length ?? 0}|${f.text?.length ?? 0}`;
        if (version !== had) {
          had = version;
          setSong(f.title ? fromFeed(f) : undefined);
          setLoading(false);
        }
        show({ id, title: f.title ?? f.album ?? "Vinyl", artist: f.artist ?? "", thumb: feedCover(f), duration: f.duration ?? 0, playing: true });
        return POLL_MS;
      }
      if (!server || !plexToken) return POLL_MS;
      const sent = seconds();
      const sessions = await fetchSessions(server, plexToken);
      if (!alive) return 0;
      const rank = (s?: string) => (s === "playing" || s === "buffering" ? 0 : s === "paused" ? 1 : 2);
      const s = [...sessions].sort((a, b) => rank(a.Player?.state) - rank(b.Player?.state))[0];
      if (!s || rank(s.Player?.state) === 2) {
        had = "";
        setSong(undefined);
        show(undefined);
        return IDLE_MS;
      }
      const playing = s.Player?.state === "playing";
      const id = `${s.Player?.machineIdentifier}|${s.ratingKey}`;
      clock.current.report(id, (s.viewOffset ?? 0) / 1000, (sent + seconds()) / 2, { playing, exact: false });
      show({
        id,
        title: s.title,
        artist: s.grandparentTitle ?? "",
        thumb: buildThumb(s, server, plexToken) ?? "",
        duration: (Number(s.duration) || 0) / 1000,
        playing,
      });
      if (had !== id) {
        had = id;
        setSong(undefined);
        setLoading(true);
        fetch(`/lrc/${s.ratingKey}`)
          .then((r) => (r.ok ? r.text() : ""))
          .catch(() => "")
          .then((t) => {
            if (!alive || had !== id) return;
            setSong(t ? parseLyrics(t) : undefined);
            setLoading(false);
          });
      }
      return playing ? POLL_MS : POLL_MS * 2;
    };

    const tick = async () => {
      let wait = POLL_MS * 2;
      try {
        wait = await look();
      } catch {
        /* keep what is shown on a passing error */
      }
      if (alive) timer = setTimeout(tick, wait);
    };
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [server, plexToken]);

  const note = !now
    ? listening
      ? "Listening to the record…"
      : "Lyrics show here when music plays"
    : loading
      ? ""
      : song
        ? ""
        : now.id.startsWith("lp|") && listening
          ? "Listening for the song…"
          : "No lyrics for this song";

  return (
    <div className={`ly ${now && !now.playing ? "ly-paused" : ""}`}>
      {now?.thumb && <div className="ly-back" style={{ backgroundImage: `url("${now.thumb}")` }} />}
      {now && (
        <header>
          <b>{now.title}</b>
          <span>{now.artist}</span>
        </header>
      )}
      {song && now && <Words key={now.id} song={song} clock={clock.current} duration={now.duration} />}
      {note && <p className="ly-note">{note}</p>}
    </div>
  );
};

const Words: FunctionComponent<{ song: NonNullable<Song>; clock: Clock; duration: number }> = ({ song, clock, duration }) => {
  const box = useRef<HTMLDivElement>(null);
  const roll = useRef<HTMLDivElement>(null);
  const lines = "lines" in song ? song.lines : undefined;
  const guessed = useMemo(() => !!lines && lines.every((l) => l.guessed), [lines]);

  // Drawn by hand, sixty times a second: only the line being sung changes, and React has no part in it.
  useEffect(() => {
    const el = roll.current!;
    const frame = box.current!;
    let shown = -2;
    let height = 0;
    let id = 0;
    const centre = (i: number) => {
      const row = el.children[Math.max(0, i)] as HTMLElement | undefined;
      if (row) el.style.transform = `translateY(${frame.clientHeight * 0.42 - row.offsetTop - row.offsetHeight / 2}px)`;
    };
    const fill = (i: number, t: number) => {
      const row = el.children[i];
      if (row && lines) lines[i].words.forEach((w, k) => (row.children[k] as HTMLElement).style.setProperty("--p", `${(sung(w, t) * 100).toFixed(1)}%`));
    };
    const draw = () => {
      id = requestAnimationFrame(draw);
      const at = clock.at(seconds());
      if (at === undefined) return;
      const t = at + lead;
      if (!lines) {
        const room = Math.max(0, el.scrollHeight - frame.clientHeight * 0.7);
        el.style.transform = `translateY(${frame.clientHeight * 0.12 - room * Math.min(1, Math.max(0, duration ? t / duration : 0))}px)`;
        return;
      }
      const i = lineAt(lines, t);
      if (i !== shown || frame.clientHeight !== height) {
        height = frame.clientHeight;
        shown = i;
        [...el.children].forEach((row, k) => {
          row.className = k < i ? "past" : k === i ? "now" : "next";
          if (k !== i) fill(k, k < i ? Infinity : -Infinity);
        });
        centre(i);
      }
      if (i >= 0) fill(i, t);
    };
    draw();
    return () => cancelAnimationFrame(id);
  }, [lines, clock, duration]);

  return (
    <div className="ly-box" ref={box}>
      <div className={`ly-roll ${lines ? "" : "ly-plain"}`} ref={roll}>
        {lines
          ? lines.map((l, i) => (
              <p key={i} className="next">
                {l.words.map((w, k) => (
                  <span key={k}>{w.text}</span>
                ))}
              </p>
            ))
          : (song as { text: string[] }).text.map((t, i) => <p key={i}>{t || " "}</p>)}
      </div>
      {(guessed || !lines) && (
        <small title={lines ? "This file only times whole lines: the words are estimated" : "These lyrics have no times: they scroll with the song"}>
          {lines ? "words estimated" : "not timed"}
        </small>
      )}
    </div>
  );
};
