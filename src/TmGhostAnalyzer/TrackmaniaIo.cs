using System.Text.Json.Nodes;

namespace TmGhostAnalyzer;

/// <summary>Public trackmania.io API: leaderboards, map info and ghost downloads (no login needed).</summary>
public static class TrackmaniaIo
{
    const string Base = "https://trackmania.io";
    static readonly HttpClient Http = CreateClient();

    static HttpClient CreateClient()
    {
        var c = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        // trackmania.io asks API users to identify their tool
        c.DefaultRequestHeaders.UserAgent.ParseAdd("TmGhostAnalyzer/1.0 (open-source ghost comparison tool)");
        return c;
    }

    public static string GhostDir => Path.Combine(ReplayLibrary.AppDataDir, "ghosts");

    public static async Task<object> Leaderboard(string uid, int offset, int length)
    {
        var json = await Http.GetStringAsync($"{Base}/api/leaderboard/map/{Uri.EscapeDataString(uid)}?offset={offset}&length={length}");
        var root = JsonNode.Parse(json);
        var tops = root?["tops"]?.AsArray() ?? [];
        return tops.Select(e => new
        {
            position = (int?)e?["position"],
            time = (int?)e?["time"],
            name = (string?)e?["player"]?["name"],
            accountId = (string?)e?["player"]?["id"],
            zone = (string?)e?["player"]?["zone"]?["name"],
            url = (string?)e?["url"],
        }).ToList();
    }

    public static async Task<object?> MapInfo(string uid)
    {
        var json = await Http.GetStringAsync($"{Base}/api/map/{Uri.EscapeDataString(uid)}");
        var m = JsonNode.Parse(json);
        if (m is null) return null;
        return new
        {
            name = (string?)m["name"],
            author = (string?)m["authorplayer"]?["name"],
            authorTime = (int?)m["authorScore"],
            thumbnail = (string?)m["thumbnailUrl"],
        };
    }

    static readonly string[] CampaignTypes = ["seasonal", "weeklyshorts", "weeklygrands", "club"];

    /// <summary>One page of campaigns of a type (seasonal, weeklyshorts, weeklygrands, club).</summary>
    public static async Task<object> Campaigns(string type, int page, string? search)
    {
        if (!CampaignTypes.Contains(type)) throw new ArgumentException($"Unknown campaign type '{type}'.");
        var url = $"{Base}/api/campaigns/{type}/{Math.Max(0, page)}";
        if (!string.IsNullOrWhiteSpace(search)) url += "?search=" + Uri.EscapeDataString(search.Trim());
        var root = JsonNode.Parse(await Http.GetStringAsync(url));
        var list = root?["campaigns"]?.AsArray() ?? [];
        return new
        {
            pageCount = (int?)root?["pageCount"] ?? 1,
            campaigns = list.Select(c => new
            {
                id = (int?)c?["id"],
                name = (string?)c?["name"],
                clubId = (int?)c?["clubid"],
                clubName = (string?)c?["clubname"],
                mapCount = (int?)c?["mapcount"],
                timestamp = (long?)c?["timestamp"],
            }).ToList(),
        };
    }

    /// <summary>The maps of one campaign. club = "seasonal" / "weeklyshorts" / ... for official ones, else the club id.</summary>
    public static async Task<object> Campaign(string club, int id)
    {
        if (!(CampaignTypes.Contains(club) || club.All(char.IsDigit)) || club.Length == 0)
            throw new ArgumentException("Bad campaign club.");
        var c = JsonNode.Parse(await Http.GetStringAsync($"{Base}/api/campaign/{club}/{id}"));
        return new
        {
            name = (string?)c?["name"],
            maps = (c?["playlist"]?.AsArray() ?? []).Select(m => new
            {
                uid = (string?)m?["mapUid"],
                name = (string?)m?["name"],
                authorTime = (int?)m?["authorScore"],
            }).Where(m => m.uid != null).ToList(),
        };
    }

    /// <summary>Download (or reuse) a leaderboard ghost and return its path.</summary>
    public static async Task<string> DownloadGhost(string uid, string accountId, int time, string url)
    {
        if (!url.StartsWith("/api/download/ghost/", StringComparison.Ordinal))
            throw new InvalidOperationException("Unexpected ghost URL.");
        Directory.CreateDirectory(GhostDir);
        string Safe(string s) => string.Concat(s.Select(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_' ? ch : '_'));
        var path = Path.Combine(GhostDir, $"{Safe(uid)}_{Safe(accountId)}_{time}.Ghost.Gbx");
        if (File.Exists(path)) return path;
        var bytes = await Http.GetByteArrayAsync(Base + url);
        if (bytes.Length < 3 || bytes[0] != 'G' || bytes[1] != 'B' || bytes[2] != 'X')
            throw new InvalidDataException("The downloaded ghost is not a Gbx file.");
        await File.WriteAllBytesAsync(path, bytes);
        return path;
    }
}
