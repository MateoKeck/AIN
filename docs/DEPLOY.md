# Running AINA for other people

AINA is one Node process with no dependencies and no database. It keeps three things on disk
(the story library, cached audio, cost metrics) in `DATA_DIR`. Anything that can run Node 20.12+
and keep a folder can host it.

Nothing here has been signed up for or paid for. Pick one; each needs an account that is yours to
create.

## Before you share it

1. Set `ACCESS_CODE`. Without one the app only answers on the computer it runs on. With one, it
   listens for other devices and asks every visitor for the code.
2. Serve it over HTTPS. Phones will not install the app or keep the sign-in cookie reliably without it.
   Every option below gives you HTTPS.
3. Keep `DATA_DIR` on a disk that survives restarts, or every restart re-voices the day's audio
   (which costs money once a paid voice is connected).
4. Set `ADMIN_TOKEN` if you want corrections, publisher removal, personal invite codes and the
   cost report. They are then available from the editor console at `/editor` and from
   `npm run admin`.
5. Keep `ACCESS_CODE` to yourself and give each person their own code with
   `npm run admin -- invite "Their name"`. Anyone who knows `ACCESS_CODE` can only be removed by
   changing it for everybody.

## Option A: your own Mac, shared privately (free, good for a first demo)

Run it with an access code:

```bash
ACCESS_CODE=choose-a-code npm start
```

Then put a private tunnel in front of it so a phone or an investor's laptop can reach it over HTTPS.
Tailscale (Funnel or a shared tailnet) and Cloudflare Tunnel both have free tiers. The app stops
when the Mac sleeps.

Do not rely on the Mac system voice for anything public: it is a development stand-in. Connect a
production voice first (see [MEDIA.md](MEDIA.md)).

## Option B: a small always-on host (a few dollars a month)

The repository includes a `Dockerfile`. Any host that runs a container with a persistent volume
works: Fly.io, Render, Railway, or a small VPS.

```bash
docker build -t aina .
```

```bash
docker run -d -p 127.0.0.1:3000:3000 -v aina-data:/data -e ACCESS_CODE=choose-a-code aina
```

The container speaks plain HTTP. That command publishes it on the host's loopback address only,
so nothing reaches it until HTTPS is in front: on a VPS, run a reverse proxy that terminates
HTTPS (see Option C) and forwards to `127.0.0.1:3000`. Hosts such as Fly.io, Render and Railway
terminate HTTPS for you and route to the container's port, so there you use their port setting
instead of `-p`. Either way, set `TRUST_PROXY=1` (below).

Set the keys you have (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `ELEVENLABS_API_KEY`, `ADMIN_TOKEN`)
as secrets on the host, never in the image. Mount the volume at `/data`. The container's health
check requests `/login`.

The container file was written without Docker available on the development machine, so it has
not been built there. The CI workflow (`.github/workflows/ci.yml`) builds the image and checks
that it starts and answers on `/login`; it has not been run on a real host yet.

One process only: the library is a JSON file with a single writer. Do not scale to more than one
instance until it moves to a database (see [ARCHITECTURE.md](../ARCHITECTURE.md)).

## Option C: without a container

On any Linux host with Node 20.12 or newer:

```bash
ACCESS_CODE=choose-a-code HOST=127.0.0.1 DATA_DIR=/var/lib/aina PORT=3000 node src/server.js
```

Put it behind a reverse proxy on the same machine that terminates HTTPS and passes
`X-Forwarded-Proto`, which the app uses to mark its cookies secure. With Caddy the whole
configuration is the domain name and where the app listens (the address and port must match the
`HOST` and `PORT` above):

```
news.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

`HOST=127.0.0.1` matters: with an access code the app otherwise listens on every interface, and
port 3000 would stay reachable around the proxy.

## Behind a proxy or a host's load balancer: set `TRUST_PROXY=1`

On Fly.io, Render, Railway, behind Caddy or nginx, or through a tunnel, every request reaches the
app from the proxy's own address. Set `TRUST_PROXY=1` so the sign-in limiter counts wrong guesses
per visitor (it reads the last `X-Forwarded-For` entry, the one your proxy added). Without it,
all visitors share one allowance of eight wrong codes per 15 minutes.

Set it only when both of these are true, because the app believes that header from whoever
connects:

1. **The proxy is the only way in.** Nothing else can reach the app's port: bind it to loopback
   (`HOST=127.0.0.1`) for a proxy on the same machine, or restrict the port to the proxy with
   firewall or private-network rules. A visitor who can connect directly can send any
   `X-Forwarded-For` they like and get a fresh allowance each time.

   With Docker, `-p 127.0.0.1:3000:3000` covers access from the host only, and only fully on
   Docker Engine 28.0.0 or newer: on older releases other machines on the same local network
   can still reach a port published to localhost, so add a firewall rule that blocks port 3000
   from outside first. Other containers on the same Docker network can also reach the app's
   container directly, whatever is published: put the app and its proxy on a network that no
   other container joins.
2. **The proxy appends to or replaces `X-Forwarded-For`** (Caddy, nginx with
   `proxy_add_x_forwarded_for`, and the hosts above do). A proxy that passes the visitor's own
   header through unchanged gives the same hole.

Leave it unset when the app is reached directly.

The limiter also has a ceiling of 300 wrong codes per 15 minutes from all addresses together.
Only guesses that got past the per-visitor limit count toward it, so one address cannot use it
up. It stops a distributed guessing run; the trade-off is that such a run, from many addresses,
can briefly block new sign-ins (people already signed in are unaffected). Choose a long access code.

To withdraw one person's access, run `npm run admin -- revoke-invite <inviteId>` (the id is in
`npm run admin -- invites`). To sign everyone out, change `ACCESS_CODE` (or `SESSION_SECRET`) and
restart: every existing session ends, and invited readers sign in again with their own codes.

Sign-in cookies and podcast feed addresses are signed with a key made from a random secret and
the access code together, never the code alone, so nothing a reader or a podcast app holds can
be used to test guesses at the code. The secret is `SESSION_SECRET` if you set one. Otherwise the
server makes one the first time it starts and keeps it in `DATA_DIR/server-secret` (readable by
its own user only). If that file is lost, everyone signs in again and podcast feed addresses
change, so set `SESSION_SECRET` yourself when the data folder does not survive restarts or when
more than one copy of the server runs. Updating from a version before this one signs everyone
out once.

## The podcast feed

Readers can follow their daily briefing in a podcast app (Listen, then "Get this every day in your
podcast app"). Two things to know before you turn on a paid voice:

- A podcast app downloads the day's episode whether or not the person listens, so every follower's
  briefing is voiced every day. Stories are voiced once and shared, and `TTS_DAILY_CHAR_LIMIT`
  still caps the day's spend. Set `PODCAST_FEED=off` to switch the feed off.
- The feed contains full links to the audio. They are built from the address the request arrived
  at; if your proxy hides that, set `PUBLIC_URL=https://your.address`.

## What it costs to run

- **Hosting**: the smallest instance on any of the hosts above is enough for a private beta.
- **Writing and voice**: only once keys are set, and only once per story, not per reader.
  `npm run costs` reports what has actually been used and projects cost per reader; the daily voice
  cap is `TTS_DAILY_CHAR_LIMIT`.
- **Content**: nothing. Every enabled source is openly licensed (see [SOURCES.md](SOURCES.md)).

## After deploying

- Open `/api/status` while signed in: every feed should report `ok`.
- `npm run check-feeds` from the host confirms the feeds are reachable from its network.
- Install it on a phone from the browser's "Add to Home Screen".
