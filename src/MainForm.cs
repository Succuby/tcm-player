using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace TcmPlayer;

sealed class MainForm : Form
{
    static readonly Color Ink = Color.FromArgb(0x0B, 0x0D, 0x0C);
    static readonly Color Gold = Color.FromArgb(0xD9, 0xB2, 0x5F);
    static readonly Color Verdigris = Color.FromArgb(0x4F, 0xD1, 0xC5);
    static readonly Color Plum = Color.FromArgb(0xB0, 0x7A, 0xD9);
    static readonly Color Green = Color.FromArgb(0x22, 0xC5, 0x5E);
    static readonly Color Red = Color.FromArgb(0xEF, 0x44, 0x44);
    static readonly Color Muted = Color.FromArgb(0x9A, 0x9A, 0x90);
    static readonly Color Field = Color.FromArgb(0x16, 0x18, 0x16);

    const string PlayerPage = "https://bootybay.quest/apps/tcm/";

    readonly TcmServer server = new();
    readonly Settings settings = Settings.Load();
    readonly CancellationTokenSource lifetime = new();
    readonly Label statusDot, statusText, libraryLabel, folderLabel;
    readonly TextBox linkBox;
    readonly Button copyButton, openButton, folderButton;
    readonly CheckBox autostart;
    readonly LinkLabel enableLink;
    readonly System.Windows.Forms.Timer copiedTimer = new() { Interval = 1500 };
    readonly System.Windows.Forms.Timer statsTimer = new() { Interval = 2000 };
    readonly bool atStartup;
    readonly Panel body;
    readonly NotifyIcon tray;
    readonly EventWaitHandle showSignal = new(false, EventResetMode.AutoReset, Program.ShowSignalName);
    bool funnelRequested, closing;
    string? enableUrl;

    public MainForm(bool atStartup)
    {
        this.atStartup = atStartup;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96f, 96f);
        Text = "TCM — Live";
        ClientSize = new Size(500, 270);
        MinimumSize = SizeFromClientSize(ClientSize);
        FormBorderStyle = FormBorderStyle.Sizable;
        MaximizeBox = true;
        StartPosition = FormStartPosition.CenterScreen;
        if (atStartup) WindowState = FormWindowState.Maximized;
        BackColor = Ink;
        ForeColor = Color.White;
        Font = new Font("Segoe UI", 10f);
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        var logo = new PictureBox
        {
            Location = new Point(20, 14), Size = new Size(48, 48),
            SizeMode = PictureBoxSizeMode.Zoom, BackColor = Ink,
        };
        var logoPath = Path.Combine(AppContext.BaseDirectory, "web", "icons", "icon-192.png");
        if (File.Exists(logoPath)) logo.Image = Image.FromFile(logoPath);

        var title = new Label
        {
            Text = "TCM", Location = new Point(76, 10), AutoSize = true,
            ForeColor = Gold, Font = new Font("Georgia", 17f, FontStyle.Bold),
        };
        var subtitle = new Label
        {
            Text = "stories for someone that matters", Location = new Point(146, 20), AutoSize = true,
            ForeColor = Verdigris, Font = new Font("Georgia", 9.5f, FontStyle.Italic),
        };
        statusDot = new Label
        {
            Text = "●", Location = new Point(78, 44), AutoSize = true, ForeColor = Plum, Font = new Font("Segoe UI", 9f),
        };
        statusText = new Label
        {
            Text = "Starting…", Location = new Point(94, 44), AutoSize = true, ForeColor = Color.White,
            Font = new Font("Segoe UI", 9f),
        };

        linkBox = new TextBox
        {
            Location = new Point(20, 80), Size = new Size(320, 30), ReadOnly = true,
            BorderStyle = BorderStyle.FixedSingle, BackColor = Field, ForeColor = Color.White,
            Font = new Font("Consolas", 10.5f), TabStop = false, Text = PlayerPage,
        };
        copyButton = MakeButton("Copy", Gold, new Point(348, 78), new Size(70, 30));
        openButton = MakeButton("Open", Verdigris, new Point(424, 78), new Size(56, 30));
        copyButton.Click += (_, _) => CopyLink();
        // On the rig itself, open the local copy: browsers here see the rig's private address and
        // would ask before letting the public page reach it.
        openButton.Click += (_, _) => Launch(TcmServer.LocalUrl);
        copiedTimer.Tick += (_, _) => { copiedTimer.Stop(); copyButton.Text = "Copy"; };

        libraryLabel = new Label
        {
            Text = "Reading the folder…", Location = new Point(20, 120), AutoSize = true, ForeColor = Color.White,
            Font = new Font("Segoe UI", 9.5f),
        };
        folderLabel = new Label
        {
            Location = new Point(20, 144), Size = new Size(370, 20), AutoEllipsis = true, ForeColor = Muted,
            Font = new Font("Segoe UI", 9f), Text = settings.Folder,
        };
        folderButton = MakeButton("Folder…", Plum, new Point(400, 140), new Size(80, 28));
        folderButton.Click += (_, _) => PickFolder();

        autostart = new CheckBox
        {
            Text = "Start with Windows (keeps the library online after a restart)",
            Location = new Point(20, 176), AutoSize = true, ForeColor = Color.White, Font = new Font("Segoe UI", 9f),
        };
        try { autostart.Checked = Settings.StartsWithWindows; } catch { }
        autostart.CheckedChanged += (_, _) =>
        {
            try { Settings.StartsWithWindows = autostart.Checked; }
            catch (Exception ex) { MessageBox.Show(ex.Message, "Couldn't change the startup setting"); }
        };

        enableLink = new LinkLabel
        {
            Location = new Point(20, 204), Size = new Size(460, 36), Visible = false,
            LinkColor = Gold, ActiveLinkColor = Plum, VisitedLinkColor = Gold,
            ForeColor = Color.White, Font = new Font("Segoe UI", 9f),
            Text = "Public links are switched off in your Tailscale account. Click here to turn them on.",
        };
        const string linkWords = "Click here to turn them on";
        enableLink.LinkArea = new LinkArea(enableLink.Text.IndexOf(linkWords, StringComparison.Ordinal), linkWords.Length);
        enableLink.LinkClicked += (_, _) => { if (enableUrl is not null) Launch(enableUrl); };

        var footer = new Label
        {
            Text = "Audio streams from this PC. Close this window or Quit in the tray to go offline.",
            Location = new Point(20, 244), AutoSize = true, ForeColor = Muted, Font = new Font("Segoe UI", 8.5f),
        };

        // Everything sits on one fixed-size panel kept centred, so the window can be maximized.
        body = new Panel { Location = Point.Empty, Size = new Size(500, 270), BackColor = Ink };
        body.Controls.AddRange([logo, title, subtitle, statusDot, statusText, linkBox, copyButton, openButton,
            libraryLabel, folderLabel, folderButton, autostart, enableLink, footer]);
        Controls.Add(body);
        Resize += (_, _) =>
        {
            body.Location = new Point(Math.Max(0, (ClientSize.Width - body.Width) / 2),
                                      Math.Max(0, (ClientSize.Height - body.Height) / 2));
        };

        // Tray icon next to the clock: click to bring the window back, right-click for more.
        var menu = new ContextMenuStrip();
        menu.Items.Add("Show TCM", null, (_, _) => ShowWindowNow()).Font = new Font(menu.Font, FontStyle.Bold);
        menu.Items.Add("Open the player", null, (_, _) => Launch(TcmServer.LocalUrl));
        menu.Items.Add("Copy the public link", null, (_, _) => CopyLink());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Quit (go offline)", null, (_, _) => Close());
        tray = new NotifyIcon { Icon = Icon ?? SystemIcons.Application, Text = "TCM — Live", Visible = true, ContextMenuStrip = menu };
        tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) ShowWindowNow(); };

        // A second launch (desktop shortcut) signals this one to come forward.
        ThreadPool.RegisterWaitForSingleObject(showSignal, (_, _) =>
        {
            if (!closing && IsHandleCreated) BeginInvoke(ShowWindowNow);
        }, null, Timeout.Infinite, executeOnlyOnce: false);

        statsTimer.Tick += (_, _) => UpdateStats();
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    static Button MakeButton(string text, Color back, Point at, Size size)
    {
        var b = new Button
        {
            Text = text, Location = at, Size = size, BackColor = back, ForeColor = Color.Black,
            FlatStyle = FlatStyle.Flat, Font = new Font("Segoe UI", 9.5f, FontStyle.Bold), Cursor = Cursors.Hand,
        };
        b.FlatAppearance.BorderSize = 0;
        return b;
    }

    void SetStatus(Color dot, string text)
    {
        statusDot.ForeColor = dot;
        statusText.Text = text;
    }

    void UpdateStats()
    {
        var lib = server.Library;
        if (lib is null) return;
        if (!Directory.Exists(lib.Folder))
        {
            libraryLabel.Text = "The folder isn't reachable (drive unplugged?)";
            libraryLabel.ForeColor = Red;
            return;
        }
        libraryLabel.ForeColor = Color.White;
        var n = server.ActiveStreams;
        libraryLabel.Text = $"{lib.Count} recordings  ·  {n} stream{(n == 1 ? "" : "s")} playing now";
        var tip = $"TCM — Live · {n} playing";
        tray.Text = tip.Length > 63 ? tip[..63] : tip;
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        // Keep the startup entry current (older builds registered it with --min).
        try { if (Settings.StartsWithWindows) Settings.StartsWithWindows = true; } catch { }
    }

    void ShowWindowNow()
    {
        Show();
        // SW_RESTORE brings a minimized window back to what it was before (maximized stays maximized).
        if (WindowState == FormWindowState.Minimized) ShowWindow(Handle, 9);
        Activate();
        BringToFront();
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        // Windows can override the first show state of a process (e.g. how it was launched), so re-apply it.
        if (atStartup && WindowState != FormWindowState.Maximized) WindowState = FormWindowState.Maximized;
        await StartAsync();
    }

    async Task StartAsync()
    {
        SetStatus(Plum, "Starting the library server…");
        try
        {
            await server.StartAsync(Path.Combine(AppContext.BaseDirectory, "web"), settings.Folder);
        }
        catch (Exception ex)
        {
            SetStatus(Red, $"Couldn't start on port {TcmServer.Port}. Is TCM already running?");
            Debug.WriteLine(ex);
            return;
        }
        UpdateStats();
        statsTimer.Start();

        if (Tailscale.Exe is null) { SetStatus(Gold, "On this PC only: Tailscale isn't installed."); return; }

        SetStatus(Plum, "Opening the public link…");
        var dns = await Tailscale.GetDnsNameAsync();
        if (dns is null) { SetStatus(Gold, "On this PC only: Tailscale isn't running or signed in."); return; }

        funnelRequested = true;
        Tailscale.Result result;
        try
        {
            result = await Tailscale.FunnelOnAsync(TcmServer.Port, OnFunnelOutput, lifetime.Token);
        }
        catch (Exception ex)
        {
            result = new Tailscale.Result(-1, "", ex.Message);
        }
        if (closing) return;

        if (result.ExitCode == 0)
        {
            enableLink.Visible = false;
            SetStatus(Green, $"LIVE on bootybay.quest (rig: https://{dns}:{Tailscale.FunnelPort}/)");
        }
        else
        {
            var reason = result.AllOutput.Trim();
            if (reason.Length > 90) reason = reason[..90] + "…";
            SetStatus(Red, "Public link failed: only this PC can listen");
            new ToolTip().SetToolTip(statusText, reason);
            linkBox.Text = TcmServer.LocalUrl;
        }
    }

    void OnFunnelOutput(string line)
    {
        var m = Regex.Match(line, @"https://login\.tailscale\.com/\S+");
        if (!m.Success || closing) return;
        BeginInvoke(() =>
        {
            enableUrl = m.Value;
            enableLink.Visible = true;
            SetStatus(Gold, "Waiting for public links to be turned on in Tailscale…");
        });
    }

    void PickFolder()
    {
        using var dlg = new FolderBrowserDialog
        {
            Description = "Folder with the MP3 recordings", SelectedPath = settings.Folder, UseDescriptionForTitle = true,
        };
        if (dlg.ShowDialog(this) != DialogResult.OK || dlg.SelectedPath == settings.Folder) return;
        settings.Folder = dlg.SelectedPath;
        settings.Save();
        MessageBox.Show("Saved. Close TCM and open it again to stream from the new folder.", "TCM");
        folderLabel.Text = settings.Folder;
    }

    void CopyLink()
    {
        try
        {
            Clipboard.SetText(linkBox.Text);
            copyButton.Text = "Copied!";
            copiedTimer.Stop();
            copiedTimer.Start();
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "Couldn't copy", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    static void Launch(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        closing = true;
        statsTimer.Stop();
        SetStatus(Plum, "Going offline…");
        Refresh();
        lifetime.Cancel();
        if (funnelRequested)
            Task.Run(Tailscale.FunnelOffAsync).Wait(TimeSpan.FromSeconds(10));
        Task.Run(async () => await server.DisposeAsync()).Wait(TimeSpan.FromSeconds(4));
        tray.Visible = false;
        tray.Dispose();
        base.OnFormClosing(e);
    }
}
