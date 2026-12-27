# Big Boy Overlay

An OBS overlay for streaming pool matches, with a password-protected control panel and a phone remote for scoring. It runs on the Azure Static Web Apps **Free** plan. Data is kept in an Azure Storage account, which costs a few cents a month at most.

## What's on screen

- Scoreboard with your logo, the match title, and a **Live** or **Tournament Replay · date** badge
- Two players, each with a name, an optional square photo, a score and their own **race to** number
- "Hill" tag when a player is one game away, and a highlighted score when they reach their target
- Ads in the top-right corner (up to 250×250, centered). Each match rotates either the ads switched on in the library or its own picked ads. Upload logos as white on a transparent background (PNG or WebP) and the overlay adds a dark outer glow so they read on bright video: it is switched on for such logos when they are uploaded, and each ad has a **Glow** checkbox to change it
- Scenes, each at its own URL so each can be its own OBS scene: **We will start shortly** (`overlay.html?scene=starting`), **We will be right back** (`?scene=brb`) and **Technical difficulties** (`?scene=technical`) are full screen with your logo and the match on air. **Instant replay** (`?scene=replay`) is a branded screen with a replay banner and two see-through windows for your replay sources (left 16:9 = 1244×700 at 124,252; right = 395×700 at 1400,252). **Instant replay 16:9** (`?scene=replay-wide`) has the same banner and one centered 16:9 window (1360×765 at 280,252). **Overhead** (`?scene=overhead`) is the same screen without a banner and one centered window (542×960 at 689,60, the right replay window's shape scaled up). **Overhead + logo** (`?scene=overhead-logo`) has one large 16:9 window on the left (1376×774 at 64,153) and your logo on the right. Ads and the scoreboard appear only on the main overlay. Copy the URLs and edit the text under Settings → Scenes for OBS
- **Store ad pages** (`overlay.html?scene=store`): full-screen pages that take turns, each a category of products from the bigboytourneys.com store with photos, names and prices, under a banner saying where to buy them, the shipping and price promises and the phone number. Set them up on the control panel's **Ad pages** tab: paste product links and the name, price and photo are read from the store page. Each page shows for its own number of seconds; `&page=<id>` holds one page (the **Preview** button).

## Matches

Create, edit, copy and delete matches on the **Matches** tab. Each match has its own title, Live/Replay and date, players, race-to numbers, scores and ads. Switch on **Doubles** for two players per side: each side gets a partner, and the scoreboard shows both names (and both photos when they have one). For 8, 9 and 10 Ball, pick **Sets** to play the match in sets, each a race to the race-to number. **Best of 3, 5, 7 or 9** ends when a side has won more than half the sets; **2 sets** or **3 sets** plays every set, and the side with more sets wins (with sets level, the side with more games in all, else the match is tied). The + and − buttons score games as usual; when a side reaches the race it wins the set, the score stays up until the next game starts the next set, and − at 0–0 goes back into the last set. The overlay shows games in the set in the small box and sets won as the big score, with "Best of 3" after the race. **8/9 Ball Mixed** takes turns between 8-Ball and 9-Ball: pick the first game, and with sets on, whether it changes every game or every set. The overlay game tab shows the game on the table ("Mixed · 9-Ball"); **⇄ Play 8-Ball now** on the Match tab or the remote changes it if the order changes at the table. One match is on air at a time: pick it on the Match tab or the phone remote, and the overlay switches. The OBS URL never changes.

## Pages

| Page | Purpose |
| --- | --- |
| `overlay.html` | OBS Browser source (1920×1080, transparent background). Public: OBS needs to load it without logging in |
| `control.html` | Control panel: scenes, matches, scores, players, ads, branding, backup. Needs a login |
| `remote.html` | Phone remote: match on air, scenes, big score buttons, players, Live/Replay. Needs a login |
| `index.html` | Landing page with setup steps |

Overlay URL options: `?scene=…` picks the scene (see above), `?demo` shows sample data, and `?bg=1` adds a checkerboard background so you can check the layout in a normal browser.

## How it works

```
 phone (remote.html) ─┐                      ┌─> overlay.html in OBS (checks every 2 s)
                      ├─> /api ─> Blob Storage┤
 PC (control.html) ───┘                      └─> other control panels (checks every 2.5 s)
        │
        └─ optional: OBS WebSocket ─> overlay.html (instant)
```

- `/api` is an Azure Functions app that comes with Static Web Apps ([api/src/index.js](api/src/index.js)). It stores everything in one Blob container: `data.json` holds settings, the match on air, saved matches, players, ads and ad pages, and `images/<id>` holds photos, ads and the logo. `GET /api/product?url=…` reads a product's name, price and photo from a bigboytourneys.com store page for the ad pages ([api/src/product.js](api/src/product.js)); it needs a login and reads no other site.
- **Reading is public**, because the overlay in OBS needs it. **Saving, uploading and deleting need a login.** The username and password are checked on the server against app settings, and a successful login sets a signed, HttpOnly session cookie that lasts 30 days. Changing the password logs everyone out.
- OBS connection details (port and password) are saved only in the browser where you enter them.
- With no API available (for example, a plain local web server), the pages fall back to saving in the browser and skip the login.

## Deploy to Azure

### 1. Storage account (holds your data)

1. Azure portal: **Create a resource → Storage account**.
   - Performance: **Standard**. Redundancy: **LRS** (cheapest).
2. Once it's created, open **Security + networking → Access keys** and copy a **Connection string**.

The app creates its own container (`bigboy-overlay`) the first time it runs.

### 2. Static Web App (hosts the site and the API)

1. Push this repository to GitHub.
2. Azure portal: **Create a resource → Static Web App**.
   - Plan type: **Free**
   - Deployment source: **GitHub**, then pick this repository and the `main` branch
   - Build preset: **Custom**
   - App location: `/`
   - Api location: `api`
   - Output location: *(leave empty)*
3. Azure adds a GitHub Actions workflow file to the repository and deploys it. Run `git pull` afterwards to get that file locally.
4. In the Static Web App, open **Settings → Environment variables** (called *Configuration* in some portal versions) and add:

   | Name | Value |
   | --- | --- |
   | `STORAGE_CONNECTION_STRING` | the connection string from step 1 |
   | `ADMIN_USERNAME` | your login name |
   | `ADMIN_PASSWORD` | your login password |
   | `SESSION_SECRET` | any long random text (optional, makes sessions harder to forge) |

   Save. The credentials only exist in Azure, never in this repository.

### 3. OBS

1. Add a **Browser** source with the URL `https://<your-site>/overlay.html`, width 1920 and height 1080.
2. Optional, for instant updates from the PC: **Tools → WebSocket Server Settings**, tick **Enable WebSocket server**. Then in the control panel, go to **Settings → OBS connection** and enter the port and password. Once connected, the **OBS scenes** card at the top of the Match tab has a button for each OBS scene (the live one is red): click one to switch OBS to it while you keep score. It follows switches made in OBS itself and picks up new or renamed scenes.
3. Optional: **Docks → Custom Browser Docks**, then add `https://<your-site>/control.html` to get the control panel inside OBS.
4. To switch scenes from **another computer or the phone**: browsers only let the site reach OBS on the same computer, so the control panel on the OBS computer passes scene switches along. Add `https://<your-site>/control.html` as an OBS **Custom Browser Dock**, log in, and under **Settings → OBS connection** connect with host `localhost` and tick **Connect automatically**. While that dock is open and connected, the control panel on any other computer and the phone remote show the OBS scene buttons too; a switch usually takes well under a second. Scene switches go through two tiny files of their own on the server (`GET`/`PUT /api/obs/command` and `/api/obs/state`, login required), and the dock checks for new ones about three times a second from a background worker, so it keeps up even when the dock is behind another tab. That is roughly 10,000 small requests an hour while the dock is connected, a fraction of a cent. The dock reports in every minute, and the buttons disappear elsewhere a few minutes after it closes.
5. **Instant replay macro**: under the scene buttons (control panel and phone), **▶ Instant replay** rewinds the replay scene to the start of its delay buffer, puts it live, and afterwards goes back to the scene that was live before. It is built for a replay scene with a delayed copy of a camera: a source (e.g. a Source Clone) with Exeldro's **Dynamic Delay** filter. The macro finds that filter in the replay scene, presses its *Skip begin* hotkey (through OBS WebSocket), and when the replay is over switches back and, once the transition has finished, presses *Skip end* so the filter is live again for next time. **■ End replay** goes back early; pressing ▶ again while it is up starts over; switching to another scene by hand cancels the return. Under **Settings → Instant replay**: the scene (defaults to the first OBS scene with "replay" in its name), the length (blank = as long as the delay buffer) and **Slow motion** (the filter's slow-forward speed, 50% by default, so the replay takes twice as long). Without a Dynamic Delay filter the scene is simply shown for 10 seconds. **The delayed source must be in every scene you start a replay from**, at the bottom under the camera so it isn't seen: the filter only records while its source is drawn in the live scene, and with nothing recorded the replay is one frozen picture (the control panel warns when this happens). Clone the camera itself rather than a scene, so the clone can also go into the scene that holds that camera.

### 4. Phone

Open `https://<your-site>/remote.html` and log in. On iPhone, use **Share → Add to Home Screen**, and on Android, **⋮ → Add to Home screen**, to get an app-like icon.

## Costs

- Static Web Apps Free plan: free, including the API.
- Blob Storage: the data is a few MB at most, which costs well under a cent a month. Each check the overlay makes is one storage read. That's about 1,800 reads per streaming hour, which also comes to well under a cent. Even leaving OBS open around the clock is less than a dollar a month.

## Run locally

- **Without the API** (browser storage, no login): serve the folder with any static file server and open `/control.html`.
- **With the API**: install [Azure Functions Core Tools](https://learn.microsoft.com/azure/azure-functions/functions-run-local) and the [Static Web Apps CLI](https://azure.github.io/static-web-apps-cli/) (`npm i -g @azure/static-web-apps-cli`). Copy `api/local.settings.example.json` to `api/local.settings.json` and fill it in. You can use [Azurite](https://learn.microsoft.com/azure/storage/common/storage-use-azurite) for storage. Then run `cd api && npm install && cd .. && swa start . --api-location api`.

## Troubleshooting

- **Settings → Storage says "Saved in this browser only".** The API isn't running or isn't reachable. In the Azure portal, check the GitHub Actions deploy log and confirm that **Api location** is `api`.
- **"Server storage isn't working (500 …)".** The message usually names the missing app setting. Check `STORAGE_CONNECTION_STRING`.
- **"Login is not set up".** Add `ADMIN_PASSWORD` in the Static Web App's environment variables.
- **OBS shows old data.** Right-click the Browser source, choose **Properties**, then **Refresh cache of current page**.
