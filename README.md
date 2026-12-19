# TCM — stories for someone that matters

A web player for a Romanian radio-theatre collection (Teatru radiofonic, 1951–2018) that **stays on the owner's PC**.
Nothing is uploaded: `TCM Live.exe` streams the MP3s straight from their folder through Tailscale Funnel, and the
player page on [bootybay.quest/apps/tcm](https://bootybay.quest/apps/tcm/) plays them.

## Using it
Double-click **TCM Live.exe** on the PC that holds the recordings. A small window shows whether the library is live,
how many recordings it found and how many people are listening. Close the window to take the library offline. Tick
**Start with Windows** to keep it online after a restart.

## The player
- Search by author, title or year (accents don't matter: `soacra` finds `Soacră`), sort by author, title or year.
- Play, pause, back 15 s, forward 30 s, previous/next, seek, speed (0.75–1.5×), volume; lock-screen controls on phones.
- Remembers where you stopped in every story and resumes there; marks stories you've finished.
- **Playlists on your device:** tap **+** on a story, or **Select** several and add them at once. Reorder, rename,
  shuffle, delete. **Export** a playlist as a small `.json` file and **Import** it on another device.
  Playlists live only in that browser (localStorage), never on the server.

## Folder layout
| Path | What it is |
|---|---|
| `TCM Live.exe` | Built launcher (not in git): serves `web\` and the audio on `localhost:18840`, publishes it with Tailscale Funnel on port 10000 |
| `web\` | The player page (`index.html`, `style.css`, `app.js`); the same files are deployed to bootybay.quest under `/apps/tcm/` |
| `web\icons\tcm.svg` | The art-nouveau TCM logo (also used, animated, on the bootybay.quest card) |
| `src\` | C# source for the launcher |
| `tools\make-icons.py` | Renders the logo to the PNG/ICO icons (headless Edge + Pillow) |
| `build.ps1` | Rebuilds `TCM Live.exe` (needs the .NET 10 SDK) |
| `tcm.json` | Optional, next to the exe: `{ "Folder": "D:\\path\\to\\mp3s" }` (the **Folder…** button writes it) |

## How it works
- `GET /api/library` lists the MP3s directly inside the folder (not subfolders), parsed from names like
  `Author - Title @(1978).mp3`. Each recording's id is a hash of its file name, so saved playlists keep working as
  files are added. The list refreshes by itself when the folder changes.
- `GET /audio/<id>` streams one file with range requests (seeking). Only files in the list can be requested, by id;
  no other path on the PC is reachable. At most 40 streams at once.
- CORS allows bootybay.quest (and its Pages previews); the player also works on the rig's own link,
  `https://therig.tailc43328.ts.net:10000/`.
- Only the port-10000 Funnel entry is added and removed; Free Radio's 443 entry and the other serve entries are left alone.
- Devices inside the rig's own Tailscale network resolve the rig to its private 100.x address, so Chrome/Edge ask
  for "local network access" before bootybay.quest may reach it. Allow it, or use the rig's own link.
