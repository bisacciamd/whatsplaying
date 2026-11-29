import { getSessionPlayers, refreshSessionPlayer } from "./sessions";
import { updateMediaPlayer } from "./media_player";
import { BaseMediaPlayerServer } from "./server.interface";

const server: BaseMediaPlayerServer = {
  client_identifier: "srv",
  protocol: "https",
  address: "192-168-1-64.abc.plex.direct",
  port: 32400,
  uri: "https://192-168-1-64.abc.plex.direct:32400",
};

const track = (machineIdentifier: string, state = "playing") => ({
  type: "track",
  ratingKey: "4242",
  title: "Carbon Phrases",
  grandparentTitle: "Alkaloid",
  parentTitle: "Numen",
  thumb: "/library/metadata/4200/thumb/1700000000",
  parentThumb: "/library/metadata/4200/thumb/1700000000",
  duration: 300000,
  viewOffset: 120000,
  Media: [{ id: 1, Part: [{ id: 2, Stream: [{ id: 3, streamType: 2 }] }] }],
  Player: { machineIdentifier, title: "Desktop", product: "Plexamp", state, local: true },
  User: { id: "1", title: "giando" },
});

const sessions = (...metadata: unknown[]) =>
  JSON.stringify({ MediaContainer: { size: metadata.length, Metadata: metadata } });

describe("Plex sessions as now-playing source", () => {
  beforeEach(() => fetchMock.resetMocks());

  it("turns a music session into a playing player with server-side art", async () => {
    fetchMock.mockResponseOnce(sessions(track("5d0e1740")));
    const [p] = await getSessionPlayers(server, "tok");
    expect(fetchMock.mock.calls[0][0]).toBe(`${server.uri}/status/sessions`);
    expect(p.isSession).toBe(true);
    expect(p.clientIdentifier).toBe("5d0e1740");
    expect(p.state).toBe("playing");
    expect(p.time).toBe(120000);
    expect(p.duration).toBe(300000);
    expect(p.metadata?.title).toBe("Carbon Phrases");
    expect(p.metadata?.grandparentTitle).toBe("Alkaloid");
    expect(p.metadata?.thumb).toContain(`${server.uri}/photo/:/transcode?`);
    expect(p.metadata?.thumb).toContain(encodeURIComponent("/library/metadata/4200/thumb/1700000000"));
    // playback commands go through the server, which proxies them to the client
    expect(p.uri).toBe(server.uri);
  });

  it("ignores video sessions", async () => {
    fetchMock.mockResponseOnce(sessions({ ...track("tv"), type: "episode" }));
    expect(await getSessionPlayers(server, "tok")).toEqual([]);
  });

  it("returns no players (not an error) when the server is unreachable", async () => {
    fetchMock.mockRejectOnce(new Error("offline"));
    expect(await getSessionPlayers(server, "tok")).toEqual([]);
  });

  it("maps paused and buffering", async () => {
    fetchMock.mockResponseOnce(sessions(track("a", "paused"), track("b", "buffering")));
    const [a, b] = await getSessionPlayers(server, "tok");
    expect(a.state).toBe("paused");
    expect(b.state).toBe("playing");
  });

  it("marks the player stopped once its session ends", async () => {
    fetchMock.mockResponseOnce(sessions(track("5d0e1740")));
    const [p] = await getSessionPlayers(server, "tok");
    fetchMock.mockResponseOnce(sessions());
    const after = await refreshSessionPlayer(p);
    expect(after.state).toBe("stopped");
  });

  it("updateMediaPlayer refreshes session players from /status/sessions", async () => {
    fetchMock.mockResponseOnce(sessions(track("5d0e1740")));
    const [p] = await getSessionPlayers(server, "tok");
    fetchMock.mockResponseOnce(sessions({ ...track("5d0e1740"), title: "Next Track", ratingKey: "4243" }));
    const next = await updateMediaPlayer(p, 1);
    expect(fetchMock.mock.calls[1][0]).toBe(`${server.uri}/status/sessions`);
    expect(next.metadata?.title).toBe("Next Track");
    expect(next.metadata?.playQueueItemID).toBe(4243);
  });
});
