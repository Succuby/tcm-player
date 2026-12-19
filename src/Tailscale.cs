using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;

namespace TcmPlayer;

/// <summary>Thin wrapper over the tailscale CLI, used to publish the library through Tailscale Funnel on port 10000.</summary>
static class Tailscale
{
    public static string? Exe { get; } = Find();

    static string? Find()
    {
        var standard = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Tailscale", "tailscale.exe");
        if (File.Exists(standard)) return standard;
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try
            {
                var p = Path.Combine(dir.Trim(), "tailscale.exe");
                if (File.Exists(p)) return p;
            }
            catch { }
        }
        return null;
    }

    public record Result(int ExitCode, string StdOut, string AllOutput);

    public static async Task<Result> RunAsync(string args, TimeSpan timeout, Action<string>? onLine = null,
        CancellationToken ct = default)
    {
        var psi = new ProcessStartInfo(Exe!, args)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        using var p = new Process { StartInfo = psi };
        var stdout = new StringBuilder();
        var all = new StringBuilder();
        p.OutputDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            lock (all) { stdout.AppendLine(e.Data); all.AppendLine(e.Data); }
            onLine?.Invoke(e.Data);
        };
        p.ErrorDataReceived += (_, e) =>
        {
            if (e.Data is null) return;
            lock (all) all.AppendLine(e.Data);
            onLine?.Invoke(e.Data);
        };

        p.Start();
        p.BeginOutputReadLine();
        p.BeginErrorReadLine();

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        if (timeout != Timeout.InfiniteTimeSpan) cts.CancelAfter(timeout);
        try
        {
            await p.WaitForExitAsync(cts.Token);
        }
        catch (OperationCanceledException)
        {
            try { p.Kill(entireProcessTree: true); } catch { }
            return new Result(-1, stdout.ToString(), all.ToString());
        }
        p.WaitForExit(); // flush redirected output
        return new Result(p.ExitCode, stdout.ToString(), all.ToString());
    }

    /// <summary>The rig's MagicDNS name, e.g. therig.tailc43328.ts.net, or null if Tailscale isn't running.</summary>
    public static async Task<string?> GetDnsNameAsync()
    {
        var r = await RunAsync("status --json", TimeSpan.FromSeconds(10));
        if (r.ExitCode != 0) return null;
        try
        {
            var n = JsonNode.Parse(r.StdOut);
            if (n?["BackendState"]?.ToString() != "Running") return null;
            var dns = n?["Self"]?["DNSName"]?.ToString().TrimEnd('.');
            return string.IsNullOrEmpty(dns) ? null : dns;
        }
        catch
        {
            return null;
        }
    }

    public const int FunnelPort = 10000;

    /// <summary>Publishes http://127.0.0.1:{port} at https://&lt;rig&gt;:10000/.
    /// If Funnel isn't enabled for the tailnet, the CLI prints an enable link and waits until it is.</summary>
    public static Task<Result> FunnelOnAsync(int port, Action<string> onLine, CancellationToken ct) =>
        RunAsync($"funnel --bg --yes --https={FunnelPort} {port}", Timeout.InfiniteTimeSpan, onLine, ct);

    /// <summary>Removes only the 10000 entry (Free Radio keeps 443); other serve/funnel entries on the rig are left alone.</summary>
    public static Task<Result> FunnelOffAsync() =>
        RunAsync($"funnel --https={FunnelPort} off", TimeSpan.FromSeconds(8));
}
