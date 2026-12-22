using System;
using System.IO;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Net.Http.Headers;

namespace TcmPlayer;

/// <summary>
/// Local web server: serves the player page, the list of recordings and the audio itself
/// (with range requests, so listeners can seek). Listens on loopback only; Tailscale Funnel
/// forwards public traffic to it. Nothing is ever uploaded anywhere.
/// </summary>
sealed class TcmServer : IAsyncDisposable
{
    public const int Port = 18840;
    public static string LocalUrl => $"http://localhost:{Port}/";

    const int MaxStreams = 40;
    static readonly string[] Origins =
    {
        "https://bootybay.quest", "https://www.bootybay.quest", "https://bootybay.pages.dev",
    };

    readonly SemaphoreSlim streamSlots = new(MaxStreams);
    WebApplication? app;
    public Library? Library { get; private set; }
    int active;
    public int ActiveStreams => Volatile.Read(ref active);

    public async Task StartAsync(string webRoot, string folder)
    {
        Library = new Library(folder);

        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            ContentRootPath = AppContext.BaseDirectory,
            WebRootPath = webRoot,
        });
        builder.Logging.ClearProviders();
        builder.Services.AddCors(o => o.AddDefaultPolicy(p => p
            .SetIsOriginAllowed(IsAllowedOrigin)
            .WithMethods("GET", "HEAD")
            .WithHeaders("Range")
            .WithExposedHeaders("Content-Range", "Content-Length", "Accept-Ranges", "ETag")));
        builder.WebHost.UseKestrel(k =>
        {
            k.Listen(IPAddress.Loopback, Port);
            k.Listen(IPAddress.IPv6Loopback, Port);
        });

        app = builder.Build();
        // On devices inside the tailnet the rig's name resolves to its private 100.x address, so browsers
        // ask before a public page (bootybay.quest) may call it. Answer that preflight with a yes.
        app.Use(async (ctx, next) =>
        {
            if (HttpMethods.IsOptions(ctx.Request.Method) &&
                ctx.Request.Headers.ContainsKey("Access-Control-Request-Private-Network"))
                ctx.Response.Headers["Access-Control-Allow-Private-Network"] = "true";
            await next();
        });
        app.UseCors();

        var types = new FileExtensionContentTypeProvider();
        types.Mappings[".webmanifest"] = "application/manifest+json";
        app.UseDefaultFiles();
        app.UseStaticFiles(new StaticFileOptions
        {
            ContentTypeProvider = types,
            OnPrepareResponse = c => c.Context.Response.Headers.CacheControl = "no-cache",
        });

        app.MapGet("/api/ping", () => Results.Json(new { ok = true, count = Library.Count }));
        app.MapGet("/api/library", LibraryJson);
        app.MapMethods("/audio/{id}", new[] { "GET", "HEAD" }, Audio);

        await app.StartAsync();
    }

    static bool IsAllowedOrigin(string origin)
    {
        if (Array.IndexOf(Origins, origin) >= 0) return true;
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var u)) return false;
        return (u.Scheme == "https" && u.Host.EndsWith(".bootybay.pages.dev", StringComparison.OrdinalIgnoreCase))
            || u.Host is "localhost" or "127.0.0.1"
            || u.Host.EndsWith(".localhost", StringComparison.OrdinalIgnoreCase); // local previews of the site
    }

    IResult LibraryJson(HttpContext ctx)
    {
        var (json, etag) = Library!.Snapshot();
        ctx.Response.Headers.ETag = etag;
        ctx.Response.Headers.CacheControl = "no-cache";
        if (ctx.Request.Headers.IfNoneMatch == etag) return Results.StatusCode(304);
        return Results.Bytes(json, "application/json");
    }

    async Task Audio(HttpContext ctx, string id)
    {
        var res = ctx.Response;
        var track = id.Length == 12 ? Library!.Find(id) : null;
        if (track is null) { res.StatusCode = 404; return; }
        if (!await streamSlots.WaitAsync(0)) { res.StatusCode = 503; res.Headers.RetryAfter = "5"; return; }
        Interlocked.Increment(ref active);
        try
        {
            FileStream fs;
            try
            {
                fs = new FileStream(track.Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete,
                    64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
            }
            catch (IOException) { res.StatusCode = 503; return; }
            catch (UnauthorizedAccessException) { res.StatusCode = 403; return; }

            var info = new FileInfo(track.Path);
            var tag = new EntityTagHeaderValue("\"" + track.Id + info.Length.ToString("x") + "\"");
            res.Headers.CacheControl = "public, max-age=86400";
            var mime = track.Path.EndsWith(".mp3", StringComparison.OrdinalIgnoreCase) ? "audio/mpeg" : "audio/mp4";
            var result = Results.File(fs, mime, fileDownloadName: null,
                lastModified: info.LastWriteTimeUtc, entityTag: tag, enableRangeProcessing: true);
            await result.ExecuteAsync(ctx);
        }
        catch (IOException) { /* listener left */ }
        catch (OperationCanceledException) { }
        finally
        {
            Interlocked.Decrement(ref active);
            streamSlots.Release();
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (app is not null)
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            try { await app.StopAsync(cts.Token); } catch { }
            await app.DisposeAsync();
        }
        Library?.Dispose();
    }
}
