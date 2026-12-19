using System;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

namespace TcmPlayer;

static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        using var mutex = new Mutex(true, "TcmPlayer.Live.SingleInstance", out bool first);
        if (!first)
        {
            MessageBox.Show("TCM is already running.", "TCM", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        Application.ThreadException += (_, e) =>
            MessageBox.Show(e.Exception.Message, "TCM error", MessageBoxButtons.OK, MessageBoxIcon.Error);

        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm(startMinimized: args.Contains("--min")));
    }
}
