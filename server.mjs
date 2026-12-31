// Serves the built app, and passes on Calpera's read-only feed (the turntable) under /calpera:
// an https page may not call the Mac's http address, and the browser may not reach it at all.
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, process.env.PUBLIC_DIR ?? "public");
const mounted = join(here, "config.json");
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".txt": "text/plain",
  ".png": "image/png", ".ico": "image/x-icon", ".svg": "image/svg+xml", ".woff": "font/woff", ".woff2": "font/woff2",
};

async function fileOf(path) {
  if (path === "/config.json" && (await stat(mounted).catch(() => null))?.isFile()) return mounted;
  const file = normalize(join(root, path));
  if (file.startsWith(root + sep) && (await stat(file).catch(() => null))?.isFile()) return file;
  return extname(path) ? null : join(root, "index.html"); // the app's own routes
}

async function calpera(path, res) {
  const base = await readFile(mounted, "utf8").then((t) => JSON.parse(t).calperaUrl).catch(() => undefined);
  if (!base || !/^\/(now|cover\/\d+\.jpg)$/.test(path)) return res.writeHead(404).end();
  try {
    const r = await fetch(base.replace(/\/$/, "") + path, { signal: AbortSignal.timeout(2500) });
    const body = Buffer.from(await r.arrayBuffer());
    const type = r.headers.get("content-type") ?? "application/octet-stream";
    res.writeHead(r.status, { "Content-Type": type, "Cache-Control": path === "/now" ? "no-store" : "max-age=86400" }).end(body);
  } catch {
    // The Mac is asleep or away: the normal state of things, not an error.
    if (path === "/now") res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end('{"playing":false}');
    else res.writeHead(502).end();
  }
}

// The lyrics of a track in Plex, as text: the .lrc beside the song when the music folder is mounted
// (Plex drops its word times, and lists new files late), else whatever Plex has.
const PLEX = (process.env.PLEX_URL ?? "").replace(/\/$/, "");
const [seen, music] = (process.env.MUSIC_MAP ?? "").split("=>"); // the folder as Plex sees it => as we do

async function lyrics(key, res) {
  const token = await readFile(mounted, "utf8").then((t) => JSON.parse(t).plexToken).catch(() => undefined);
  if (!PLEX || !token) return res.writeHead(404).end();
  const plex = async (path, Accept) => {
    const r = await fetch(PLEX + path, { headers: { Accept, "X-Plex-Token": token }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`Plex answered ${r.status}`);
    return r;
  };
  const send = (text) => res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache" }).end(text);
  try {
    const track = (await (await plex(`/library/metadata/${key}`, "application/json")).json()).MediaContainer?.Metadata?.[0];
    const part = track?.type === "track" ? track.Media?.[0]?.Part?.[0] : undefined;
    if (!part) return res.writeHead(404).end();
    if (music && part.file?.startsWith(seen + "/")) {
      const file = normalize(join(music, part.file.slice(seen.length)));
      const lrc = file.slice(0, -extname(file).length) + ".lrc";
      const text = lrc.startsWith(music + sep) && (await readFile(lrc, "utf8").catch(() => ""));
      if (text) return send(text);
    }
    const streams = (part.Stream ?? []).filter((s) => s.streamType === 4 && s.key);
    const best = streams.find((s) => s.format === "lrc") ?? streams[0];
    if (!best) return res.writeHead(404).end();
    send(await (await plex(best.key, "*/*")).text());
  } catch {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }
}

createServer(async (req, res) => {
  try {
    if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (path.startsWith("/calpera/")) return await calpera(path.slice(8), res);
    const track = /^\/lrc\/(\d+)$/.exec(path);
    if (track) return await lyrics(track[1], res);
    const file = await fileOf(path);
    if (!file) return res.writeHead(404).end();
    const s = await stat(file);
    const etag = `"${s.size.toString(36)}-${Math.floor(s.mtimeMs).toString(36)}"`;
    const head = { ETag: etag, "Cache-Control": path.startsWith("/assets/") ? "max-age=31536000, immutable" : "no-cache" };
    if (req.headers["if-none-match"] === etag) return res.writeHead(304, head).end();
    res.writeHead(200, { ...head, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Content-Length": s.size });
    if (req.method === "HEAD") return res.end();
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  } catch {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
}).listen(process.env.PORT ?? 5000, () => console.log("listening on", process.env.PORT ?? 5000));

for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0)); // node as process 1 ignores them otherwise
