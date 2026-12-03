import { BaseMediaPlayerServer } from "./server.interface";
import { MediaPlayer, MetadataFlat, MetadataWithChildren } from "./media-player.type";
import { getClientIdentifier } from "./utils/clientIdentifier";

/**
 * Now-playing from the Plex SERVER's session list (/status/sessions).
 *
 * The original app only learned about playback by polling each client's own
 * companion endpoint (`<client>/player/timeline/poll`) straight from the browser.
 * That misses most real playback: Plexamp on a Mac/iPhone advertises http-only
 * addresses, which an https page (the Caddy :15056 vhost, the Homepage iframe)
 * may not call (mixed content); a phone off the LAN or on Tailscale is simply
 * unreachable; Plex Web and many TV apps expose no companion endpoint at all.
 * The server knows about every stream regardless, and it is already reachable
 * (the album gallery loads from it), so sessions are the reliable source.
 *
 * A session "player" points its uri at the server: playback commands sent to
 * `${server}/player/playback/...` with X-Plex-Target-Client-Identifier (already in
 * mediaPlayerHeaders) are proxied by the server to the client, when it allows it.
 */

type PlexSession = MetadataWithChildren & {
  viewOffset?: number;
  Player?: {
    machineIdentifier: string;
    title?: string;
    product?: string;
    platform?: string;
    version?: string;
    state?: string;
    local?: boolean;
  };
  User?: { id?: string; title?: string };
};

const headers = (token: string) => ({
  Accept: "application/json",
  "X-Plex-Token": token,
  "X-Plex-Client-Identifier": getClientIdentifier(),
  "X-Plex-Product": "What's Playing",
});

export async function fetchSessions(server: BaseMediaPlayerServer, token: string, timeoutMs = 4000): Promise<PlexSession[]> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const response = await fetch(`${server.uri}/status/sessions`, { headers: headers(token), signal: ctrl.signal });
    if (!response.ok) {
      throw new Error(`Plex /status/sessions answered ${response.status}`);
    }
    const data = await response.json();
    // Music only: this is an album-art display. Videos keep the gallery.
    return ((data?.MediaContainer?.Metadata ?? []) as PlexSession[]).filter(
      (m) => m.type === "track" && m.Player?.machineIdentifier,
    );
  } finally {
    clearTimeout(t);
  }
}

export function buildThumb(metadata: MetadataWithChildren, server: BaseMediaPlayerServer, token: string): string | undefined {
  const isTidal = metadata.attribution === "com.tidal";
  // Session/queue tracks normally carry the album art as `thumb`; fall back to the album's.
  const thumbUrl = isTidal ? metadata.parentThumb : (metadata.thumb ?? metadata.parentThumb);
  if (!thumbUrl) return undefined;
  if (isTidal) return `https://images.plex.tv/photo/?url=${thumbUrl}`;
  const params = new URLSearchParams({
    width: "1080",
    height: "1080",
    url: thumbUrl,
    quality: "90",
    format: "jpeg",
    "X-Plex-Token": token,
  });
  return `${server.uri}/photo/:/transcode?${params.toString()}`;
}

export const flattenMetadata = (metadata: MetadataWithChildren): MetadataFlat => {
  const media = metadata.Media?.[0];
  const part = media?.Part?.[0];
  const stream = part?.Stream?.find((s) => !!s.key) ?? part?.Stream?.[0];
  return {
    ...metadata,
    Media: { ...media, Part: { ...part, Stream: { ...stream } } },
  } as MetadataFlat;
};

const toState = (state?: string): MediaPlayer["state"] => {
  if (state === "playing" || state === "buffering") return "playing";
  if (state === "paused") return "paused";
  return "stopped";
};

export function sessionToPlayer(session: PlexSession, server: BaseMediaPlayerServer, token: string): MediaPlayer {
  const p = session.Player!;
  const metadata = {
    ...flattenMetadata(session),
    thumb: buildThumb(session, server, token) ?? "",
    // MediaDisplay reloads lyrics when this changes; sessions have no queue item id.
    playQueueItemID: Number(session.ratingKey) || 0,
  } as MetadataFlat;
  return {
    name: p.title || p.product || "Plex",
    product: p.product ?? "Plex",
    productVersion: p.version ?? "1.0",
    clientIdentifier: p.machineIdentifier,
    protocol: server.protocol,
    address: server.address,
    port: server.port,
    uri: server.uri,
    token,
    server,
    state: toState(p.state),
    shuffle: "0",
    repeat: "0",
    volume_level: 0,
    is_volume_muted: false,
    duration: Number(session.duration) || 0,
    time: Number(session.viewOffset) || 0,
    isSession: true,
    metadata,
  };
}

export async function getSessionPlayers(server: BaseMediaPlayerServer, token: string): Promise<MediaPlayer[]> {
  try {
    const sessions = await fetchSessions(server, token);
    return sessions.map((s) => sessionToPlayer(s, server, token));
  } catch (e) {
    console.warn("Could not read Plex sessions:", e);
    return [];
  }
}

/** Refreshes a session player; marks it stopped once its session is gone. */
export async function refreshSessionPlayer(player: MediaPlayer): Promise<MediaPlayer> {
  try {
    const sessions = await fetchSessions(player.server, player.token);
    const mine = sessions.find((s) => s.Player?.machineIdentifier === player.clientIdentifier);
    if (!mine) return { ...player, state: "stopped" };
    return sessionToPlayer(mine, player.server, player.token);
  } catch (e) {
    console.warn(`Failed to refresh session for "${player.name}":`, e);
    return player;
  }
}
