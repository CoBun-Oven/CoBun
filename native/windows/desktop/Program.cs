using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace CoBun
{
    internal static class Program
    {
        private const string Instance = @"Local\CoBun.Desktop";
        internal static bool Chinese => CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";

        internal static void Diagnostic(string stage, Exception error = null)
        {
            if (Environment.GetEnvironmentVariable("COBUN_DESKTOP_DIAGNOSTICS") != "1") return;
            var detail = error == null ? "" :
                $" {error.GetBaseException().GetType().Name} 0x{error.GetBaseException().HResult:X8} {error.GetBaseException().TargetSite?.Name}";
            Console.Error.WriteLine($"CoBun startup: {stage}{detail}");
        }

        private static bool IsServer()
        {
            var type = Microsoft.Win32.Registry.GetValue(
                @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "InstallationType", "") as string;
            return type != null && type.StartsWith("Server", StringComparison.OrdinalIgnoreCase);
        }

        [STAThread]
        private static int Main()
        {
            Diagnostic("main");
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                var build = Environment.OSVersion.Version.Build;
                if (build < 26100 || (build < 26200 && !IsServer()))
                {
                    MessageBox.Show(Chinese ? "CoBun 需要 Windows 11 25H2 或更高版本" :
                        "CoBun requires Windows 11 25H2 or newer", "CoBun", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return 1;
                }
                var runtime = Directory.GetParent(Application.StartupPath);
                if (ForwardToUpdate(runtime)) return 0;
                using (var activate = new EventWaitHandle(false, EventResetMode.AutoReset, Instance + ".Activate"))
                using (var instance = new Mutex(true, Instance, out var first))
                {
                    if (!first)
                    {
                        activate.Set();
                        return 0;
                    }
                    using (var window = new Workspace(runtime.FullName, activate))
                    {
                        window.StartPosition = FormStartPosition.Manual;
                        window.Location = Screen.FromPoint(Cursor.Position).WorkingArea.Location;
                        Application.Run(window);
                    }
                }
                return Environment.ExitCode;
            }
            catch (Exception error)
            {
                Diagnostic("failed", error);
                MessageBox.Show(Chinese ? "无法启动 CoBun。请重新运行安装程序。" :
                    "Could not start CoBun. Run Setup again to repair the installation.",
                    "CoBun", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        // The installed shortcut stays stable. Only the two managed slots can replace the host.
        private static bool ForwardToUpdate(DirectoryInfo runtime)
        {
            var root = runtime.Parent;
            if (root.Parent?.Name == ".cobun-updates") return false;
            var updates = Path.Combine(root.FullName, ".cobun-updates");
            var marker = new FileInfo(Path.Combine(updates, "active"));
            if (!marker.Exists || marker.Length > 32) return false;
            var slot = File.ReadAllText(marker.FullName).Trim();
            if (slot != "a" && slot != "b") return false;
            var folder = Path.Combine(updates, slot);
            var exe = Path.Combine(folder, "runtime", "desktop", "CoBun.exe");
            if (!File.Exists(exe) || !File.Exists(Path.Combine(folder, ".managed")) ||
                !File.Exists(Path.Combine(folder, "runtime", "node.exe"))) return false;
            foreach (var path in new[] { updates, folder, Path.GetDirectoryName(Path.GetDirectoryName(exe)), Path.GetDirectoryName(exe), exe })
                if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) return false;
            using (Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false })) { }
            return true;
        }
    }
}
