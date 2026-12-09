# Third-party notices

Trackmania Ghost Analyzer is licensed under the GNU GPL v3 (see `LICENSE`). The release
executable bundles the following components:

| Component | Used for | License |
|---|---|---|
| [GBX.NET](https://github.com/BigBang1112/gbx-net) | Reading Trackmania `.Gbx` replay and ghost files | MIT |
| [GBX.NET.LZO](https://github.com/BigBang1112/gbx-net) | LZO decompression of Gbx bodies (contains a port of the LZO library) | GPL-3.0 |
| [GBX.NET.ZLib](https://github.com/BigBang1112/gbx-net) | zlib decompression of ghost telemetry | MIT |
| [Microsoft.Web.WebView2](https://www.nuget.org/packages/Microsoft.Web.WebView2) | Hosting the user interface | Microsoft WebView2 SDK license (BSD-style) |
| [.NET runtime](https://github.com/dotnet/runtime) and Windows Forms | Application runtime (self-contained) | MIT |

Because GBX.NET.LZO is GPL-3.0, the whole application is distributed under GPL-3.0.

Leaderboards and leaderboard ghosts come from the public [trackmania.io](https://trackmania.io) API.
This project is not affiliated with or endorsed by Ubisoft Nadeo or trackmania.io.
Trackmania is a trademark of Ubisoft Entertainment.
