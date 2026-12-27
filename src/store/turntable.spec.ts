import { feedToPlayer, getTurntable, refreshTurntable, turntableLyrics } from "./turntable";
import { getLyrics, updateMediaPlayer } from "./media_player";

const feed = {
  playing: true, release: 7, artist: "Protest The Hero", album: "Within", title: "Liberty Spike", position: 74.5, duration: 343, cover: true, link: "https://x/7",
};
const json = { headers: { "content-type": "application/json" } };

describe("The turntable, through Calpera", () => {
  beforeEach(() => fetchMock.resetMocks());

  it("is a player while a record plays", async () => {
    fetchMock.mockResponseOnce(JSON.stringify(feed), json);
    const [p] = await getTurntable();
    expect(p).toMatchObject({ name: "Turntable", state: "playing", time: 74000, duration: 343000 });
    expect(p.metadata).toMatchObject({ title: "Liberty Spike", grandparentTitle: "Protest The Hero", thumb: "/calpera/cover/7.jpg" });
  });

  it("is not listed when idle, unreachable or not set up", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ playing: false }), json);
    expect(await getTurntable()).toEqual([]);
    fetchMock.mockRejectOnce(new Error("offline"));
    expect(await getTurntable()).toEqual([]);
    fetchMock.mockResponseOnce("<html></html>", { headers: { "content-type": "text/html" } });
    expect(await getTurntable()).toEqual([]);
  });

  it("stops when the side ends, and shows an unrecognised record", async () => {
    const p = feedToPlayer(feed);
    fetchMock.mockResponseOnce(JSON.stringify({ playing: false }), json);
    expect((await updateMediaPlayer(p, 1)).state).toBe("stopped");
    fetchMock.mockResponseOnce(JSON.stringify({ playing: true, release: null, title: null, position: null, cover: false }), json);
    expect((await refreshTurntable(p)).metadata).toMatchObject({ title: "Vinyl", thumb: "" });
  });

  it("gives timed and plain lyrics, and reloads them for a new track", async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ ...feed, lines: [[1, "one"], [3, ""], [4, "two"]] }), json);
    const l = await getLyrics(feedToPlayer(feed));
    expect(l?.timed).toBe(true);
    expect(l?.Line.map((x) => [x.startOffset, x.endOffset, x.Span[0]?.text])).toEqual([[1000, 2999, "one"], [3000, 3999, undefined], [4000, Infinity, "two"]]);
    fetchMock.mockResponseOnce(JSON.stringify({ ...feed, text: "a\nb" }), json);
    expect((await turntableLyrics())?.timed).toBe(false);
    const id = (f: object) => feedToPlayer({ ...feed, ...f }).metadata?.playQueueItemID;
    expect(id({})).not.toBe(id({ title: "The Mariner" }));
    expect(id({ position: 80 })).toBe(id({}));
  });
});
