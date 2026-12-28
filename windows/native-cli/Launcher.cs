using System;
using System.Diagnostics;
using System.IO;
using System.Text;

internal static class MultiVisionLauncher
{
    // Quote for the Windows argv parser, not for cmd.exe.
    private static string Quote(string value)
    {
        var text = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\') { slashes++; continue; }
            text.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            text.Append(c);
            slashes = 0;
        }
        return text.Append('\\', slashes * 2).Append('"').ToString();
    }

    public static int Main(string[] args)
    {
        try
        {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            string runtime = Path.Combine(root, "runtime");
            var start = new ProcessStartInfo(Path.Combine(runtime, "node.exe"));
            start.Arguments = Quote(Path.Combine(root, @"app\src\cli.cjs"));
            foreach (string arg in args) start.Arguments += " " + Quote(arg);
            start.UseShellExecute = false;
            start.EnvironmentVariables["PATH"] = runtime + ";" + Environment.GetEnvironmentVariable("PATH");
            // The child owns Ctrl+C handling. Keep the launcher available to return its exit code.
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; };
            using (Process child = Process.Start(start))
            {
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("MultiVision could not start: " + error.Message);
            return 1;
        }
    }
}
