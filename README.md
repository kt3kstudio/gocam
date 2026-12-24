# gocam

gocam watches a go board through a camera and writes the game record in real
time. It is a PWA: open it on a phone, point the phone at the board, and play.

- **Reads boards from an angle.** The grid is found automatically and the
  perspective is corrected, including the height of the stones.
- **Announces each move** by voice (in Japanese), such as 「黒、16の4」.
- **Live spectating.** Anyone with the link sees each move as it is played.
- **Archive.** Finished games are stored online, can be replayed move by move,
  and can be saved as SGF.
- **Works offline.** Games are stored on the device first and synchronized when
  the connection is back.

19x19, 13x13 and 9x9 boards are supported. Boards may have any distinct color,
with dark or light lines; gray and white ones cannot be told from the stones.
The user interface is in Japanese.

## Recording a game

1. Fix the phone with a stand so that the whole board is visible. Looking down
   at 40 degrees or more works best. Avoid lamps reflecting on the board.
2. Enter the players and press 「カメラを開く」.
3. The size of the board is detected. It can be changed until the first move.
   Check that the blue grid lies on the lines of the board. If it does not, drag
   the four circles to the outermost **line crossings** (not to the edge of the
   wood). The corner marked "1" becomes the top-left of the record;
   「向きを回す」 rotates it.
4. Press 「この位置で記録する」. Stones already on the board, such as a
   handicap, become the starting position. White moves first if there are more
   black stones than white ones.
5. Play. Press 「終局」 at the end and enter the result.

If the record is wrong, use 「1手戻す」 (take back) and 「図で入力」 (tap the
diagram to enter a move). A stone that is moved or taken back on the board is
corrected automatically after about four seconds. A pass has to be entered with
「パス」.

## Architecture

```
phone (PWA)  --PUT whole game-->  Cloudflare Worker  --WebSocket-->  spectators
                                    GameRoom: one Durable Object per game
                                    Library:  one Durable Object, the list
```

| Path                     | Content                                             |
| ------------------------ | --------------------------------------------------- |
| `src/vision/detect.ts`   | Finds the grid: Hough lines, vanishing points, fit  |
| `src/vision/classify.ts` | Decides black / white / empty for each point        |
| `src/vision/tracker.ts`  | Turns noisy observations into legal moves           |
| `src/go/`                | Rules, the game record and SGF                      |
| `src/ui/`                | Pages, written as [Cell][cell] components           |
| `worker/`                | The synchronization server                          |
| `tests/render.ts`        | Renders synthetic board photos for the vision tests |

The images never leave the device. Only the game record is sent.

The front end uses [Cell][cell], Tailwind CSS and
[Basecoat](https://basecoatui.com), and is bundled with `deno bundle`.

[cell]: https://github.com/kt3k/cell

## Development

[Deno](https://deno.com) 2.9 or later is required.

```sh
deno task worker:dev   # the server, on http://localhost:8787
deno task dev          # the app, on http://localhost:8000
deno task test
deno task check        # format, lint and types
```

Browsers only allow the camera on `localhost` or over HTTPS. To try a local
build on a phone, use an HTTPS tunnel.

## Deployment

### 1. The server (Cloudflare)

The _Worker_ workflow deploys the server whenever it changes on `main`. It needs
these repository secrets (**Settings > Secrets and variables > Actions**):

| Secret                  | Value                                                               |
| ----------------------- | ------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | An account API token with the "Edit Cloudflare Workers" permissions |
| `CLOUDFLARE_ACCOUNT_ID` | The account ID shown in the Cloudflare dashboard                    |
| `RECORDER_KEY`          | Optional, see below                                                 |

The log of the workflow shows the URL of the Worker, such as
`https://gocam.example.workers.dev`. The Durable Objects are created by the
deployment. `deno task worker:deploy` deploys from your machine instead.

By default anyone who knows the URL can record games on your server. To prevent
this, set `RECORDER_KEY` to a passphrase and enter the same one in the settings
(設定) of the app on the recording device.

### 2. The app (GitHub Pages)

1. In the repository settings, set **Pages > Source** to **GitHub Actions**.
2. Under **Secrets and variables > Actions > Variables**, add `GOCAM_API_URL`
   with the URL of the Worker.
3. Push to `main`, or run the _Pages_ workflow again.

Without `GOCAM_API_URL` the app still records games, but only on the device. The
URL can also be set per device in the settings.

## Privacy

All synchronized games, including the names of the players, are public: they are
listed on the start page for everybody who opens the app. Only the device which
recorded a game can change or delete it.
