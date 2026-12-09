# Trackmania Ghost Analyzer

Compare your Trackmania (2020) run against a faster ghost and see **where you lost time**:
a time-gap graph along the track, speed / line / steering / brake traces, a top-down map of both
racing lines, per-checkpoint sector splits, and a list of the stretches that cost you the most,
with hints such as *"you arrived 15 km/h slower"*, *"braking 0.40s vs 0.10s"* or *"different route"*.

- **Pick a map** from your own replays (found automatically in `Documents\Trackmania\Replays`) or from
  any campaign: Seasonal, Weekly Shorts, Weekly Grands or club campaigns.
- **Compare any two players:** you against someone on the world leaderboard, or two other players
  against each other. Leaderboard ghosts are downloaded from trackmania.io.
- **Or open / drag in any `.Replay.Gbx` or `.Ghost.Gbx` file**, e.g. a ghost a friend sent you.
- **Watch both runs side by side:** a synced top-down replay of each car with the live time gap,
  speed, gas/brake/steering and the loss zones overlaid.
- **Overlay on real game footage:** load a video of each run (recorded in Trackmania or with OBS),
  set where the race starts, and both videos play side by side in sync with the same overlay on top.
- Save any comparison as a standalone HTML report.

## Download

1. Go to the [latest release](../../releases/latest) and download `TmGhostAnalyzer-win-x64.zip`.
2. Unzip it anywhere and run `TmGhostAnalyzer.exe`. Nothing else to install.

Windows 10/11 (64-bit). The app uses the Microsoft Edge WebView2 runtime, which comes with Windows 11
and current Windows 10; if it's missing, the app tells you where to get it.

> **"Windows protected your PC"?** The exe isn't code-signed (signing certificates cost money), so
> SmartScreen warns about it the first few times it's downloaded. Click **More info → Run anyway**.
> You can also build it yourself from source (below).

## How to use

1. **Map:** *My replays* lists your maps, most recently played first. *Campaigns* lets you browse
   and search Seasonal, Weekly and club campaigns and pick any map in them.
2. **Player A:** usually you (your fastest run is selected). Switch to *Leaderboard* to pick
   any other player instead.
3. **Player B:** click anyone to compare against Player A.
   - *Leaderboard*: use **Next / Prev**, type a **Rank** to jump (e.g. someone just ahead of you),
     or type a name in **Find player** (searches the top 1,000; click to search deeper).
   - *My runs & files*: your other runs on the map, or files you opened.

The report opens. Hover the charts to read values; drag across a chart to zoom in; click a loss
zone or a sector to zoom there. **Mirror** flips left/right if the map ever looks mirrored.
**⚙ Folder** lets you pick your Trackmania folder if it wasn't found.

Your replays are saved by the game in `Documents\Trackmania\Replays` (personal bests are auto-saved
in `Replays\Autosaves`). Downloaded ghosts and settings are kept in `%LOCALAPPDATA%\TmGhostAnalyzer`.

## How it works

- Replays and ghosts are parsed with [GBX.NET](https://github.com/BigBang1112/gbx-net). Ghosts
  record the car's position, speed and inputs every 50 ms.
- Each of your samples is projected onto the reference ghost's path, which gives "how far along the
  reference line" you are and how far left/right of it. The time gap at each point is
  *your time − the reference's time at that same spot*.
- Sectors are split at checkpoints. As a self-check, the gap measured this way at each checkpoint is
  compared with the official split difference (usually within a few tens of ms); the report shows
  the worst mismatch.
- Loss zones are the ~2.5 s stretches where the gap grows the most; the hints compare entry speed,
  minimum speed, braking, throttle, airtime and line in that stretch.

## Build from source

Requires the [.NET 10 SDK](https://dotnet.microsoft.com/download) on Windows.

```powershell
dotnet publish src/TmGhostAnalyzer -c Release -o artifacts/publish
```

This produces one self-contained `artifacts/publish/TmGhostAnalyzer.exe`.

For UI work, run the debug build with `TMGA_WWWROOT` pointing at `src/TmGhostAnalyzer/wwwroot` so
the page is served from disk (reload with F5), and `TMGA_DEVTOOLS=1` to enable DevTools (F12).

Diagnostics without the UI:

```powershell
TmGhostAnalyzer.exe --selftest "path\to\file.Replay.Gbx" out.txt   # parse one file
TmGhostAnalyzer.exe --diagnose out.txt                              # scan replays + trackmania.io + ghost download
```

The analysis (`src/TmGhostAnalyzer/wwwroot/analysis.js`) has a parity test against reference
outputs: `node tests/analysis.test.js <folder-of-golden-json>`.

## License

GPL-3.0 (required by the bundled GBX.NET.LZO); see [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Not affiliated with Ubisoft Nadeo or trackmania.io.
