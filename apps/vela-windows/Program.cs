namespace Vela.Windows;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length == 3 && args[0] == "--mpv-worker" && int.TryParse(args[2], out int parentId))
        {
            try { MpvProcess.Run(args[1], parentId); }
            catch (Exception) { Environment.ExitCode = 1; }
            return;
        }
        if (args.Length == 2 && args[0] == "--av-report") { AvReport.Write(args[1]); return; }
        if (args.Length == 3 && args[0] == "--av-play") { AvReport.Play(args[1], args[2]); return; }
        string? smokeOutput = args.Length == 2 && args[0] == "--ui-smoke" ? args[1] : null;
        ApplicationConfiguration.Initialize();
        try
        {
            Application.Run(new MainWindow(smokeOutput));
        }
        catch (Exception error)
        {
            if (smokeOutput != null) { UiSmoke.Fail(smokeOutput, error); return; }
            MessageBox.Show($"Vela could not start. {error.GetType().Name}", "Vela",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
