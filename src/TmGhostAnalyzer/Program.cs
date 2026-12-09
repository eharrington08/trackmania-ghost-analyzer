namespace TmGhostAnalyzer;

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        // headless check used by CI / release testing: TmGhostAnalyzer.exe --selftest <file.Gbx> <out.txt>
        if (args.Length == 3 && args[0] == "--selftest")
        {
            try
            {
                var t = GhostReader.ReadFile(args[1]);
                File.WriteAllText(args[2], $"ok map={t.MapUid} time={t.RaceTimeMs} cps={t.CheckpointsMs.Count} samples={((int[])t.Samples["t"]).Length}");
                return 0;
            }
            catch (Exception ex)
            {
                File.WriteAllText(args[2], $"fail {ex.GetType().Name}: {ex.Message}");
                return 1;
            }
        }

        // TmGhostAnalyzer.exe --diagnose <out.txt>: checks replay scan, trackmania.io and ghost parsing without the UI
        if (args.Length == 2 && args[0] == "--diagnose")
        {
            var log = new System.Text.StringBuilder();
            try
            {
                var ui = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceNames().Where(n => n.StartsWith("wwwroot/")).Order();
                log.AppendLine($"ui={string.Join(",", ui)}");
                log.AppendLine($"tmDir={ReplayLibrary.TrackmaniaDir()}");
                var list = ReplayLibrary.Scan();
                log.AppendLine($"replays={list.Count} withUid={list.Count(e => e.MapUid != null)} withTime={list.Count(e => e.TimeMs != null)}");
                var first = list.First(e => e.MapUid != null);
                log.AppendLine($"newest map={first.MapName} uid={first.MapUid} time={first.TimeMs}");
                var lb = (System.Collections.IList)TrackmaniaIo.Leaderboard(first.MapUid!, 0, 3).GetAwaiter().GetResult();
                log.AppendLine($"leaderboard rows={lb.Count} first={System.Text.Json.JsonSerializer.Serialize(lb[0])}");
                var top = System.Text.Json.JsonSerializer.SerializeToNode(lb[0])!;
                var path = TrackmaniaIo.DownloadGhost(first.MapUid!, (string)top["accountId"]!, (int)top["time"]!, (string)top["url"]!).GetAwaiter().GetResult();
                var t = GhostReader.ReadFile(path);
                log.AppendLine($"ghost ok map={t.MapUid} time={t.RaceTimeMs} samples={((int[])t.Samples["t"]).Length}");
                File.WriteAllText(args[1], log.ToString());
                return 0;
            }
            catch (Exception ex) { log.AppendLine($"FAIL {ex}"); File.WriteAllText(args[1], log.ToString()); return 1; }
        }

        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainForm());
        return 0;
    }
}
