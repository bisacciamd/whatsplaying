import { FunctionComponent, useEffect, useMemo, useState } from "react";
import { useLibraryStore, useMediaPlayerStore, useUserStore } from "../store/store";
import { buildThumb, fetchSessions } from "../store/sessions";
import { feedCover, fetchFeed } from "../store/turntable";
import { BaseMediaPlayerServer } from "../store/server.interface";

/**
 * `/cover`: just the album cover, edge to edge, for a square dashboard tile
 * (Homepage iframe). No controls, captions or carousel.
 *
 * Shows what Plex is playing (server /status/sessions; a playing session wins over a
 * paused one). With nothing playing it rotates through random albums from the library.
 * A record on the turntable wins over Plex; its tile opens the record's own page.
 * The whole tile is a link that opens the shown album in Plexamp, using the same
 * listen.plex.tv/player/playback/playMedia URL that Plexamp writes to NFC tags.
 */

const POLL_MS = 5000;

export const plexampLink = (serverId: string, albumKey: string): string => {
  const uri = `server://${serverId}/com.plexapp.plugins.library/library/metadata/${albumKey}`;
  return `https://listen.plex.tv/player/playback/playMedia?uri=${encodeURIComponent(uri)}`;
};

interface Shown {
  thumb: string;
  albumKey: string;
  title: string;
  /** Instead of Plexamp: the record's page. */
  link?: string;
}

export const CoverTile: FunctionComponent = () => {
  const {
    configuration: { plexToken, intervalBetweenAlbums },
  } = useUserStore((s) => s);
  const { serverPlayer, getServerPlayer } = useMediaPlayerStore((s) => s);
  const { library, getLibrary } = useLibraryStore((s) => s);
  const [playing, setPlaying] = useState<Shown | undefined>();
  const [idleIndex, setIdleIndex] = useState(0);

  useEffect(() => {
    if (plexToken && !serverPlayer) getServerPlayer();
  }, [plexToken, serverPlayer, getServerPlayer]);

  const server: BaseMediaPlayerServer | undefined = serverPlayer?.server;

  // Now playing, from the server's sessions.
  useEffect(() => {
    if (!server || !plexToken) return;
    let alive = true;
    const tick = async () => {
      try {
        const record = await fetchFeed();
        if (record?.playing && feedCover(record)) {
          if (alive)
            setPlaying({
              thumb: feedCover(record),
              albumKey: "",
              title: `${record.artist ?? ""} - ${record.album ?? ""}`,
              link: record.link ?? undefined,
            });
          return;
        }
        const sessions = await fetchSessions(server, plexToken);
        const rank = (s: string | undefined) => (s === "playing" || s === "buffering" ? 0 : s === "paused" ? 1 : 2);
        const best = [...sessions].sort((a, b) => rank(a.Player?.state) - rank(b.Player?.state))[0];
        if (!alive) return;
        if (best && rank(best.Player?.state) < 2) {
          const thumb = buildThumb(best, server, plexToken);
          const albumKey = String(best.parentRatingKey ?? best.ratingKey);
          if (thumb) setPlaying({ thumb, albumKey, title: `${best.grandparentTitle ?? ""} - ${best.parentTitle ?? ""}` });
        } else {
          setPlaying(undefined);
        }
      } catch {
        /* keep the last cover on a transient error */
      }
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [server, plexToken]);

  // Idle rotation: random albums from the library.
  useEffect(() => {
    if (serverPlayer && plexToken && !library?.length) getLibrary(serverPlayer);
  }, [serverPlayer, plexToken, library, getLibrary]);

  const albums = useMemo(() => {
    const all = library.flatMap((l) => l.Metadata ?? []).filter((a) => a.thumb);
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [all[i], all[j]] = [all[j], all[i]];
    }
    return all;
  }, [library]);

  useEffect(() => {
    if (playing || albums.length < 2) return;
    const id = setInterval(() => setIdleIndex((i) => (i + 1) % albums.length), (intervalBetweenAlbums || 20) * 1000);
    return () => clearInterval(id);
  }, [playing, albums.length, intervalBetweenAlbums]);

  const idle = albums.length ? albums[idleIndex % albums.length] : undefined;
  const shown: Shown | undefined =
    playing ??
    (idle ? { thumb: idle.thumb, albumKey: String(idle.ratingKey), title: `${idle.parentTitle ?? ""} - ${idle.title ?? ""}` } : undefined);

  const box = { position: "fixed", inset: 0, background: "#000", display: "block" } as const;
  if (!shown || !server) return <div style={box} />;

  return (
    <a
      href={shown.link ?? plexampLink(server.client_identifier, shown.albumKey)}
      target="_blank"
      rel="noopener noreferrer"
      title={`${shown.title.trim()} (open ${shown.link ? "the record" : "in Plexamp"})`}
      style={{ ...box, cursor: "pointer" }}
    >
      <img
        key={shown.thumb}
        src={shown.thumb}
        alt={shown.title}
        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", animation: "wp-cover-fade .6s ease" }}
      />
      <style>{"@keyframes wp-cover-fade{from{opacity:0}to{opacity:1}}"}</style>
    </a>
  );
};
