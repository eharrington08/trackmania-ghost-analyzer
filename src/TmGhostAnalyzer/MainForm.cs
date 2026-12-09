using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TmGhostAnalyzer;

/// <summary>
/// The app window: a WebView2 hosting the UI in wwwroot/ (embedded in the exe, served from
/// https://app.local/). The page talks to C# through chrome.webview messages:
/// request {id, cmd, args} -> reply {id, ok, result | error}.
/// </summary>
public sealed class MainForm : Form
{
    const string Origin = "https://app.local/";
    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public MainForm()
    {
        Text = "Trackmania Ghost Analyzer";
        Width = 1400; Height = 920;
        MinimumSize = new Size(900, 600);
        StartPosition = FormStartPosition.CenterScreen;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        Controls.Add(web);
        Load += async (_, _) => await InitAsync();
    }

    async Task InitAsync()
    {
        try
        {
            // keep WebView2's profile out of the exe's folder (which may be read-only, e.g. Downloads/Program Files)
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(ReplayLibrary.AppDataDir, "WebView2"));
            await web.EnsureCoreWebView2Async(env);
        }
        catch (Exception ex)
        {
            MessageBox.Show(this,
                "Microsoft Edge WebView2 Runtime is required (it ships with Windows 10/11).\n" +
                "Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703\n\n" + ex.Message,
                Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
            return;
        }

        var core = web.CoreWebView2;
        core.Settings.AreDevToolsEnabled = Environment.GetEnvironmentVariable("TMGA_DEVTOOLS") == "1";
        core.Settings.IsStatusBarEnabled = false;
        core.AddWebResourceRequestedFilter(Origin + "*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += ServeUi;
        core.WebMessageReceived += OnMessage;
        // links to external sites open in the user's browser, not inside the app
        core.NewWindowRequested += (_, e) => { e.Handled = true; OpenExternal(e.Uri); };
        core.NavigationStarting += (_, e) =>
        {
            if (!e.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase)) { e.Cancel = true; OpenExternal(e.Uri); }
        };
        core.Navigate(Origin + "index.html");
    }

    static void OpenExternal(string uri)
    {
        if (Uri.TryCreate(uri, UriKind.Absolute, out var u) && (u.Scheme == "https" || u.Scheme == "http"))
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(u.ToString()) { UseShellExecute = true });
    }

    // ------------------------------------------------------------------ static UI files

    void ServeUi(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var rel = new Uri(e.Request.Uri).AbsolutePath.TrimStart('/');
        if (rel.Length == 0) rel = "index.html";
        Stream? stream = null;
        // dev mode: serve straight from disk so UI edits need no rebuild
        var devRoot = Environment.GetEnvironmentVariable("TMGA_WWWROOT");
        if (!string.IsNullOrEmpty(devRoot))
        {
            var full = Path.GetFullPath(Path.Combine(devRoot, rel));
            if (full.StartsWith(Path.GetFullPath(devRoot), StringComparison.OrdinalIgnoreCase) && File.Exists(full))
                stream = new MemoryStream(File.ReadAllBytes(full));
        }
        stream ??= Assembly.GetExecutingAssembly().GetManifestResourceStream("wwwroot/" + rel);
        var env = web.CoreWebView2.Environment;
        if (stream is null) { e.Response = env.CreateWebResourceResponse(null, 404, "Not Found", ""); return; }
        var type = Path.GetExtension(rel).ToLowerInvariant() switch
        {
            ".html" => "text/html; charset=utf-8", ".js" => "text/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8", ".svg" => "image/svg+xml", ".png" => "image/png",
            _ => "application/octet-stream",
        };
        e.Response = env.CreateWebResourceResponse(stream, 200, "OK", $"Content-Type: {type}\nCache-Control: no-store");
    }

    // ------------------------------------------------------------------ bridge

    async void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonNode? msg;
        try { msg = JsonNode.Parse(e.WebMessageAsJson); } catch { return; }
        var id = (int?)msg?["id"] ?? -1;
        var cmd = (string?)msg?["cmd"] ?? "";
        var args = msg?["args"] as JsonObject ?? [];
        // files dropped onto the page arrive as CoreWebView2File objects carrying their real path
        var droppedPaths = e.AdditionalObjects?.OfType<CoreWebView2File>().Select(f => f.Path).ToList() ?? [];
        object? result; string? error = null;
        try { result = await HandleCommand(cmd, args, droppedPaths); }
        catch (Exception ex) { result = null; error = ex is HttpRequestException ? $"Network error: {ex.Message}" : ex.Message; }
        var reply = JsonSerializer.Serialize(new { id, ok = error is null, result, error }, Json);
        web.CoreWebView2?.PostWebMessageAsJson(reply);
    }

    async Task<object?> HandleCommand(string cmd, JsonObject a, List<string> dropped)
    {
        string S(string k) => (string?)a[k] ?? throw new ArgumentException($"missing '{k}'");
        int I(string k, int d) => (int?)a[k] ?? d;

        switch (cmd)
        {
            case "info":
                return new { version = Application.ProductVersion.Split('+')[0], tmDir = ReplayLibrary.TrackmaniaDir() };
            case "listReplays":
                return await Task.Run(ReplayLibrary.Scan);
            case "parse":
                { var p = S("path"); return await Task.Run(() => GhostReader.ReadFile(p)); }
            case "parseDropped":
                return await Task.Run(() => ParseMany(dropped));
            case "pickFiles":
                {
                    using var dlg = new OpenFileDialog
                    {
                        Title = "Open replay or ghost files",
                        Filter = "Trackmania replays & ghosts (*.Replay.Gbx;*.Ghost.Gbx)|*.Replay.Gbx;*.Ghost.Gbx|All Gbx files (*.Gbx)|*.Gbx",
                        Multiselect = true,
                        InitialDirectory = ReplayLibrary.TrackmaniaDir() is string d ? Path.Combine(d, "Replays") : "",
                    };
                    if (dlg.ShowDialog(this) != DialogResult.OK) return new List<object>();
                    var files = dlg.FileNames.ToList();
                    return await Task.Run(() => ParseMany(files));
                }
            case "pickTmFolder":
                {
                    using var dlg = new FolderBrowserDialog { Description = "Select your Trackmania documents folder (the one containing 'Replays')", UseDescriptionForTitle = true };
                    if (dlg.ShowDialog(this) != DialogResult.OK) return null;
                    var s = ReplayLibrary.Load(); s.TmDir = dlg.SelectedPath; ReplayLibrary.Save(s);
                    return dlg.SelectedPath;
                }
            case "leaderboard":
                return await TrackmaniaIo.Leaderboard(S("uid"), I("offset", 0), Math.Clamp(I("length", 25), 1, 100));
            case "campaigns":
                return await TrackmaniaIo.Campaigns(S("type"), I("page", 0), (string?)a["search"]);
            case "campaign":
                return await TrackmaniaIo.Campaign(S("club"), I("id", 0));
            case "mapInfo":
                return await TrackmaniaIo.MapInfo(S("uid"));
            case "downloadGhost":
                {
                    var path = await TrackmaniaIo.DownloadGhost(S("uid"), S("accountId"), I("time", 0), S("url"));
                    return await Task.Run(() => GhostReader.ReadFile(path));
                }
            case "saveReport":
                {
                    using var dlg = new SaveFileDialog { Title = "Save report", Filter = "HTML file (*.html)|*.html", FileName = S("fileName") };
                    if (dlg.ShowDialog(this) != DialogResult.OK) return false;
                    await File.WriteAllTextAsync(dlg.FileName, S("html"));
                    return true;
                }
            case "openUrl":
                OpenExternal(S("url"));
                return true;
            default:
                throw new InvalidOperationException($"Unknown command '{cmd}'.");
        }
    }

    /// <summary>Parse several files; failures are reported per file instead of aborting the batch.</summary>
    static List<object> ParseMany(IEnumerable<string> paths) =>
        paths.Select(p =>
        {
            try { return (object)new { ok = true, telemetry = GhostReader.ReadFile(p) }; }
            catch (Exception ex) { return new { ok = false, file = Path.GetFileName(p), error = ex.Message }; }
        }).ToList();
}
