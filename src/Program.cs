using System;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

namespace TcmPlayer;

static class Program
{
    /// <summary>Set by a second launch (desktop shortcut, Start menu) to bring the running window forward.</summary>
    public const string ShowSignalName = "TcmPlayer.Live.Show";

    [STAThread]
    static void Main(string[] args)
    {
        using var mutex = new Mutex(true, "TcmPlayer.Live.SingleInstance", out bool first);
        if (!first)
        {
            // Already running (maybe only in the tray): ask it to show itself instead of starting twice.
            try
            {
                using var show = EventWaitHandle.OpenExisting(ShowSignalName);
                show.Set();
            }
            catch
            {
                MessageBox.Show("TCM is already running. Look for its icon next to the clock.", "TCM",
                    MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            return;
        }

        Application.ThreadException += (_, e) =>
            MessageBox.Show(e.Exception.Message, "TCM error", MessageBoxButtons.OK, MessageBoxIcon.Error);

        ApplicationConfiguration.Initialize();
        // --startup (and the older --min) = launched by Windows at sign-in: open maximized.
        bool atStartup = args.Contains("--startup") || args.Contains("--min");
        Application.Run(new MainForm(atStartup));
    }
}
