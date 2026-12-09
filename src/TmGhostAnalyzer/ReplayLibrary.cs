using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace TmGhostAnalyzer;

public sealed record ReplayEntry(string Path, string FileName, string? MapUid, string? MapName, int? TimeMs, DateTime Modified);

/// <summary>Finds local replays and reads their small uncompressed XML header (fast, no full parse).</summary>
public static partial class ReplayLibrary
{
    public static string AppDataDir { get; } = System.IO.Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TmGhostAnalyzer");

    static string SettingsPath => System.IO.Path.Combine(AppDataDir, "settings.json");

    public sealed class Settings { public string? TmDir { get; set; } }

    public static Settings Load()
    {
        try { return JsonSerializer.Deserialize<Settings>(File.ReadAllText(SettingsPath)) ?? new(); }
        catch { return new(); }
    }

    public static void Save(Settings s)
    {
        Directory.CreateDirectory(AppDataDir);
        File.WriteAllText(SettingsPath, JsonSerializer.Serialize(s));
    }

    /// <summary>The user's Trackmania documents folder: saved setting, else the usual locations.</summary>
    public static string? TrackmaniaDir()
    {
        var saved = Load().TmDir;
        if (!string.IsNullOrEmpty(saved) && Directory.Exists(saved)) return saved;
        var docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string[] candidates =
        [
            System.IO.Path.Combine(docs, "Trackmania"), System.IO.Path.Combine(docs, "Trackmania2020"),
            System.IO.Path.Combine(home, "OneDrive", "Documents", "Trackmania"),
            System.IO.Path.Combine(home, "Documents", "Trackmania"),
        ];
        return candidates.FirstOrDefault(Directory.Exists);
    }

    public static List<ReplayEntry> Scan()
    {
        var dir = TrackmaniaDir();
        var replays = dir is null ? null : System.IO.Path.Combine(dir, "Replays");
        if (replays is null || !Directory.Exists(replays)) return [];
        var list = new List<ReplayEntry>();
        foreach (var f in Directory.EnumerateFiles(replays, "*.Gbx", SearchOption.AllDirectories))
        {
            var name = System.IO.Path.GetFileName(f);
            if (!name.EndsWith(".Replay.Gbx", StringComparison.OrdinalIgnoreCase) &&
                !name.EndsWith(".Ghost.Gbx", StringComparison.OrdinalIgnoreCase)) continue;
            try { list.Add(ReadEntry(f)); } catch { /* unreadable file: skip */ }
        }
        return list.OrderByDescending(e => e.Modified).ToList();
    }

    public static ReplayEntry ReadEntry(string path)
    {
        var fi = new FileInfo(path);
        var buf = new byte[Math.Min(64 * 1024, fi.Length)];
        using (var fs = fi.OpenRead()) fs.ReadExactly(buf);
        var text = Encoding.UTF8.GetString(buf);
        string? uid = null, map = null; int? time = null;
        var h = HeaderRx().Match(text);
        if (h.Success)
        {
            var m = MapRx().Match(h.Value);
            if (m.Success) { uid = m.Groups[1].Value; map = System.Net.WebUtility.HtmlDecode(m.Groups[2].Value); }
            var t = TimeRx().Match(h.Value);
            if (t.Success && int.TryParse(t.Groups[1].Value, out var ms) && ms > 0) time = ms;
        }
        map ??= fi.Name.Split("_PersonalBest")[0];
        return new ReplayEntry(fi.FullName, fi.Name, uid, map, time, fi.LastWriteTimeUtc);
    }

    [GeneratedRegex("<header type=\"(?:replay|ghost)\".*?</header>", RegexOptions.Singleline)]
    private static partial Regex HeaderRx();
    [GeneratedRegex("<map uid=\"([^\"]*)\" name=\"([^\"]*)\"")]
    private static partial Regex MapRx();
    [GeneratedRegex("<times best=\"(-?\\d+)\"")]
    private static partial Regex TimeRx();
}
