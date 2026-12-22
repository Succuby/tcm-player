using System;
using System.IO;
using System.Text.Json;
using Microsoft.Win32;

namespace TcmPlayer;

/// <summary>tcm.json next to the exe: which folder to stream from.</summary>
sealed class Settings
{
    public const string DefaultFolder = @"F:\Teatru.Radiofonic.Colectie.1951-2018.MP3";
    public string Folder { get; set; } = DefaultFolder;

    static string FilePath => Path.Combine(AppContext.BaseDirectory, "tcm.json");

    public static Settings Load()
    {
        try
        {
            if (File.Exists(FilePath))
                return JsonSerializer.Deserialize<Settings>(File.ReadAllText(FilePath)) ?? new Settings();
        }
        catch { }
        return new Settings();
    }

    public void Save()
    {
        try { File.WriteAllText(FilePath, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true })); }
        catch { }
    }

    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string RunName = "TCM Live";

    public static bool StartsWithWindows
    {
        get
        {
            using var k = Registry.CurrentUser.OpenSubKey(RunKey);
            return k?.GetValue(RunName) is string;
        }
        set
        {
            using var k = Registry.CurrentUser.CreateSubKey(RunKey);
            if (value) k.SetValue(RunName, $"\"{Environment.ProcessPath}\" --startup");
            else k.DeleteValue(RunName, throwOnMissingValue: false);
        }
    }
}
