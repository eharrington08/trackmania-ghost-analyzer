using System.Collections.Concurrent;
using GBX.NET;
using GBX.NET.Engines.Game;
using GBX.NET.Engines.Scene;
using GBX.NET.LZO;
using GBX.NET.ZLib;

namespace TmGhostAnalyzer;

/// <summary>Telemetry of one ghost, column-oriented for the UI's analysis code.</summary>
public sealed class Telemetry
{
    public string Source { get; set; } = "";
    public string? Path { get; set; }
    public string? MapUid { get; set; }
    public string? MapName { get; set; }
    public string? Nickname { get; set; }
    public string? Login { get; set; }
    public int? RaceTimeMs { get; set; }
    public List<int> CheckpointsMs { get; set; } = [];
    public int? Respawns { get; set; }
    public Dictionary<string, object> Samples { get; set; } = [];
}

/// <summary>Reads TM2020 .Replay.Gbx / .Ghost.Gbx files with GBX.NET.</summary>
public static class GhostReader
{
    static readonly ConcurrentDictionary<string, Telemetry> Cache = new();

    static GhostReader()
    {
        Gbx.LZO = new Lzo();
        Gbx.ZLib = new ZLib();
    }

    public static Telemetry ReadFile(string path)
    {
        var fi = new FileInfo(path);
        var key = $"{fi.FullName}|{fi.Length}|{fi.LastWriteTimeUtc.Ticks}";
        if (Cache.TryGetValue(key, out var hit)) return hit;
        using var fs = File.OpenRead(path);
        var t = Read(fs, fi.Name);
        t.Path = fi.FullName;
        Cache[key] = t;
        return t;
    }

    public static Telemetry Read(Stream stream, string sourceName)
    {
        var node = Gbx.ParseNode(stream);
        string? mapUid = null, mapName = null;
        int? replayTime = null;
        List<CGameCtnGhost> ghosts;

        switch (node)
        {
            case CGameCtnReplayRecord replay:
                ghosts = replay.GetGhosts().ToList();
                mapUid = replay.MapInfo?.Id;
                mapName = replay.Challenge?.MapName;
                replayTime = replay.Time?.TotalMilliseconds;
                break;
            case CGameCtnGhost g:
                ghosts = [g];
                break;
            default:
                throw new InvalidDataException($"'{sourceName}' is not a replay or ghost file ({node?.GetType().Name ?? "unknown type"}).");
        }
        if (ghosts.Count == 0) throw new InvalidDataException($"'{sourceName}' contains no ghosts.");

        // a replay can hold several ghosts; prefer the one matching the replay's time
        var ghost = ghosts.FirstOrDefault(g => replayTime is not null && g.RaceTime?.TotalMilliseconds == replayTime)
                    ?? ghosts.OrderBy(g => g.RaceTime?.TotalMilliseconds ?? int.MaxValue).First();
        mapUid ??= ghost.Validate_ChallengeUid?.ToString();

        // the player's car is the entity with the most vehicle samples
        var samples = ghost.RecordData?.EntList
            .Select(e => e.Samples.OfType<CSceneVehicleVis.EntRecordDelta>().ToList())
            .OrderByDescending(l => l.Count)
            .FirstOrDefault() ?? [];
        if (samples.Count < 2)
            throw new InvalidDataException($"'{sourceName}' has no TM2020 ghost telemetry (older game version?).");

        int n = samples.Count;
        var t = new int[n]; var x = new float[n]; var y = new float[n]; var z = new float[n];
        var speed = new float[n]; var steer = new float[n]; var gas = new float[n]; var brake = new float[n];
        var ground = new bool[n];
        for (int i = 0; i < n; i++)
        {
            var s = samples[i];
            t[i] = s.Time.TotalMilliseconds;
            x[i] = s.Position.X; y[i] = s.Position.Y; z[i] = s.Position.Z;
            speed[i] = s.Speed; steer[i] = s.Steer; gas[i] = s.Gas; brake[i] = s.Brake;
            ground[i] = s.IsGroundContact;
        }

        return new Telemetry
        {
            Source = sourceName,
            MapUid = mapUid,
            MapName = mapName,
            Nickname = ghost.GhostNickname,
            Login = ghost.GhostLogin,
            RaceTimeMs = ghost.RaceTime?.TotalMilliseconds,
            CheckpointsMs = ghost.Checkpoints?.Select(c => c.Time?.TotalMilliseconds).OfType<int>().ToList() ?? [],
            Respawns = ghost.Respawns,
            Samples = new()
            {
                ["t"] = t, ["x"] = x, ["y"] = y, ["z"] = z, ["speed"] = speed,
                ["steer"] = steer, ["gas"] = gas, ["brake"] = brake, ["ground"] = ground,
            },
        };
    }
}
