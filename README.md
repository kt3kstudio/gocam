# gocam

gocam watches a go board through a camera and writes the game record in real
time. It is a PWA: open it on a phone, point the phone at the board, and play.

- **Reads boards from an angle.** The grid is found automatically and the
  perspective is corrected, including the height of the stones.
- **Ignores mirrored lamps.** A glare is not taken for a white stone. Points
  which cannot be read because of it are marked before the recording starts.
- **Finds the board again** if the board or the camera is moved during a game.
- **Announces each move** by voice (in Japanese), such as 「黒、16の4」.
- **Live spectating.** Anyone with the link sees each move as it is played.
- **Archive.** Finished games are stored online, can be replayed move by move,
  and can be saved as SGF.
- **Evaluation (optional).** While watching or replaying, a bar can show who is
  ahead, and a short text (in Japanese) can explain the position. Both are off
  by default.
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
| `src/vision/locator.ts`  | Finds the board again after it was moved            |
| `src/vision/tracker.ts`  | Turns noisy observations into legal moves           |
| `src/go/`                | Rules, the game record and SGF                      |
| `src/ui/`                | Pages, written as [Cell][cell] components           |
| `worker/`                | The synchronization server                          |
| `tests/render.ts`        | Renders synthetic board photos for the vision tests |

The images are processed on the device. Only the game record is sent, and some
pictures of the board unless this is turned off, see [Pictures](#pictures).

The front end uses [Cell][cell], Tailwind CSS and
[Basecoat](https://basecoatui.com), and is bundled with `deno bundle`.

[cell]: https://github.com/kt3k/cell

### Evaluation

The evaluation runs in a worker in the viewer's browser, only while it is turned
on. `src/ai/` runs a small network of
[KataGo](https://github.com/lightvector/KataGo) (`g170e-b10c128`, 11 MB,
downloaded once) and averages four orientations of the board. There is no
search, so it can misjudge fights and life and death. It assumes Japanese rules.
The text is made from the network's output by fixed rules in
`src/ai/commentary.ts`.

`tests/katago.json` holds evaluations by KataGo itself, which the tests compare
with. The network comes from KataGo's repository; its license is in
`static/katago-LICENSE.txt`.

### Pictures

While recording, the app sends up to 20 pictures per game to the server: at the
start, every five minutes, and when something is difficult (a glare, a moved
board, a contradiction, a correction by the user). They are used to improve the
recognition. This is **on by default** and can be turned off with a switch which
is shown before each recording and in the settings. Everything but the board is
painted over on the device before.

The server only accepts pictures if the secret `REVIEW_KEY` is set. To turn them
into tests:

1. Open `#/review` in the app and enter the review key. Correct the stones and
   the grid of each picture, then approve or delete it.
2. Download the approved ones and look at them again, since this repository is
   public:

   ```sh
   GOCAM_REVIEW_KEY=... deno task photos
   ```

3. `deno task test` now checks them. Commit `tests/photos/`.

Pictures are deleted from the server after 90 days, and together with their
game. Copies in the repository stay.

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

| Secret                  | Value                                                                  |
| ----------------------- | ---------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN`  | An account API token with the "Edit Cloudflare Workers" permissions    |
| `CLOUDFLARE_ACCOUNT_ID` | The account ID shown in the Cloudflare dashboard                       |
| `RECORDER_KEY`          | Optional, see below                                                    |
| `REVIEW_KEY`            | Optional, a long random text. Enables collecting [pictures](#pictures) |

The log of the workflow shows the URL of the Worker, such as
`https://gocam.example.workers.dev`. The Durable Objects are created by the
deployment. `deno task worker:deploy` deploys from your machine instead.

By default anyone who knows the URL can record games on your server. To prevent
this, set `RECORDER_KEY` to a passphrase and enter the same one in the settings
(設定) of the app on the recording device.

### 2. The app (GitHub Pages)

1. In the repository settings, set **Pages > Source** to **GitHub Actions**.
2. Push to `main`, or run the _Pages_ workflow again.

The app uses the server set in `.github/workflows/pages.yml`. In a fork, change
it there or set the repository variable `GOCAM_API_URL` to the URL of your
Worker. The URL can also be set per device in the settings.

## Privacy

All synchronized games, including the names of the players, are public: they are
listed on the start page for everybody who opens the app. Only the device which
recorded a game can change or delete it.

Pictures of the board are not public on the server: only those who know the
review key can see them. The ones chosen as test cases are published in this
repository. See [Pictures](#pictures) for how to turn this off.
