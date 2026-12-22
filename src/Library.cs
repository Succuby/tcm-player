using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;

namespace TcmPlayer;

/// <summary>One recording. Id is a hash of the file name, so it stays the same across rescans
/// (playlists saved on listeners' devices keep working when files are added).</summary>
sealed record Track(string Id, string Author, string Title, string Year, string Folder, long Size, string Path);

/// <summary>
/// The audio folder on the rig, subfolders included (audiobooks keep their chapters in folders).
/// Files are served only by id from the scanned set, so no request can reach any other path;
/// links/junctions are skipped so the scan never leaves the folder. Rescans when anything changes.
/// </summary>
sealed class Library : IDisposable
{
    public string Folder { get; }
    readonly FileSystemWatcher? watcher;
    readonly Timer debounce;
    readonly object gate = new();
    Dictionary<string, Track> byId = new();
    byte[] json = Encoding.UTF8.GetBytes("{\"count\":0,\"items\":[]}");
    string etag = "\"0\"";

    public event Action? Changed;
    public int Count { get { lock (gate) return byId.Count; } }

    public Library(string folder)
    {
        Folder = folder;
        debounce = new Timer(_ => Scan(), null, Timeout.Infinite, Timeout.Infinite);
        Scan();
        if (Directory.Exists(folder))
        {
            watcher = new FileSystemWatcher(folder)
            {
                IncludeSubdirectories = true,
                NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.Size,
            };
            FileSystemEventHandler h = (_, _) => debounce.Change(3000, Timeout.Infinite);
            watcher.Created += h; watcher.Deleted += h; watcher.Changed += h;
            watcher.Renamed += (_, _) => debounce.Change(3000, Timeout.Infinite);
            watcher.EnableRaisingEvents = true;
        }
    }

    public (byte[] Json, string ETag) Snapshot() { lock (gate) return (json, etag); }

    public Track? Find(string id) { lock (gate) return byId.TryGetValue(id, out var t) ? t : null; }

    static readonly string[] AudioExt = { ".mp3", ".m4a", ".m4b" };
    public static bool IsAudio(string path) =>
        AudioExt.Contains(System.IO.Path.GetExtension(path), StringComparer.OrdinalIgnoreCase);

    static readonly EnumerationOptions Walk = new()
    {
        RecurseSubdirectories = true,
        IgnoreInaccessible = true,
        AttributesToSkip = FileAttributes.Hidden | FileAttributes.System | FileAttributes.ReparsePoint,
    };

    [System.Runtime.InteropServices.DllImport("shlwapi.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern int StrCmpLogicalW(string a, string b);
    /// <summary>Explorer order: "Chapter 2" before "Chapter 10".</summary>
    static readonly Comparer<string> Natural = Comparer<string>.Create((a, b) => StrCmpLogicalW(a, b));

    void Scan()
    {
        var map = new Dictionary<string, Track>();
        try
        {
            if (Directory.Exists(Folder))
                foreach (var path in Directory.EnumerateFiles(Folder, "*", Walk))
                {
                    if (!IsAudio(path)) continue;
                    long size;
                    try { size = new FileInfo(path).Length; } catch { continue; }
                    if (size < 32 * 1024) continue; // still being copied, or empty
                    // Top-level files keep their old id (relative path = file name), so saved playlists still work.
                    var rel = System.IO.Path.GetRelativePath(Folder, path).Replace(System.IO.Path.DirectorySeparatorChar, '/');
                    var (author, title, year) = Parse(System.IO.Path.GetFileName(path));
                    var id = IdFor(rel);
                    map[id] = new Track(id, author, title, year, FolderLabel(rel), size, path);
                }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }

        var items = map.Values
            .OrderBy(t => t.Author.Length == 0 ? 1 : 0)
            .ThenBy(t => t.Author, StringComparer.CurrentCultureIgnoreCase)
            .ThenBy(t => t.Folder, Natural)
            .ThenBy(t => t.Title, Natural)
            .Select(t => new { id = t.Id, a = t.Author, t = t.Title, y = t.Year, f = t.Folder, s = t.Size });
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new { count = map.Count, updated = DateTimeOffset.UtcNow, items });
        var tag = "\"" + Convert.ToHexString(SHA1.HashData(bytes))[..16] + "\"";

        bool changed;
        lock (gate)
        {
            changed = tag != etag;
            byId = map; json = bytes; etag = tag;
        }
        if (changed) Changed?.Invoke();
    }

    public static string IdFor(string relativePath) =>
        Convert.ToHexString(SHA1.HashData(Encoding.UTF8.GetBytes(relativePath.ToLowerInvariant())))[..12].ToLowerInvariant();

    /// <summary>"Harry.Potter.Audiobooks/Book 1 - …/Chapter 01.mp3" → "Harry Potter Audiobooks › Book 1 - …"; "" for top-level files.</summary>
    public static string FolderLabel(string rel)
    {
        var parts = rel.Split('/');
        return string.Join(" › ", parts.Take(parts.Length - 1)
            .Select(p => p.Contains(' ') ? p : p.Replace('.', ' ').Replace('_', ' ').Trim()));
    }

    static readonly Regex YearTail = new(@"\s*@\s*\(?\s*(\d{4})?\s*\)?\s*$");

    /// <summary>"Author - Title @(1978).mp3" → (Author, Title, 1978). "--- Title @1992" has no author.</summary>
    public static (string Author, string Title, string Year) Parse(string fileName)
    {
        var s = System.IO.Path.GetFileNameWithoutExtension(fileName).Trim();
        var year = "";
        var at = s.LastIndexOf('@');
        if (at >= 0)
        {
            var m = YearTail.Match(s[at..]);
            if (m.Success) { year = m.Groups[1].Value; s = s[..at].Trim(); }
        }
        var author = "";
        if (s.StartsWith("--", StringComparison.Ordinal))
        {
            // "--- Series - Episode": no author; keep the whole rest as the title.
            s = s.TrimStart('-', ' ');
        }
        else
        {
            var dash = s.IndexOf(" - ", StringComparison.Ordinal);
            if (dash >= 0) { author = s[..dash].Trim(); s = s[(dash + 3)..].Trim(); }
        }
        return (author, s.Length == 0 ? System.IO.Path.GetFileNameWithoutExtension(fileName) : s, year);
    }

    public void Dispose()
    {
        watcher?.Dispose();
        debounce.Dispose();
    }
}
