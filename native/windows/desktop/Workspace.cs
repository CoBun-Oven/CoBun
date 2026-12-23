using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace CoBun
{
    internal sealed class Workspace : Form
    {
        private readonly string runtime;
        private readonly EventWaitHandle activate;
        private WebView2 view = new WebView2();
        private readonly CancellationTokenSource closed = new CancellationTokenSource();
        private readonly System.Windows.Forms.Timer activation = new System.Windows.Forms.Timer();
        private Process service;
        private int port;
        private bool closing;
        private bool maximized;
        private bool dark;
        private bool loaded;
        private bool integratedCaption;
        private bool supportsDrag;

        internal Workspace(string runtime, EventWaitHandle activate)
        {
            this.runtime = runtime;
            this.activate = activate;
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            Text = "CoBun";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            dark = WindowCaption.PrefersDarkMode();
            BackColor = WindowCaption.CanvasColor(dark);
            var area = Screen.FromHandle(Handle).WorkingArea;
            var placement = WindowPlacement.Load(area, DeviceDpi);
            MinimumSize = WindowPlacement.Minimum(area, DeviceDpi);
            Bounds = placement.Bounds;
            if (placement.Maximized) WindowState = FormWindowState.Maximized;
            maximized = placement.Maximized;
            loaded = true;
            WindowCaption.Apply(Handle, dark);
            AttachView();
            activation.Interval = 250;
            activation.Tick += (sender, args) =>
            {
                if (!activate.WaitOne(0)) return;
                if (WindowState == FormWindowState.Minimized)
                    WindowState = maximized ? FormWindowState.Maximized : FormWindowState.Normal;
                Activate();
            };
            activation.Start();
        }

        protected override void WndProc(ref Message message)
        {
            const int calculateSize = 0x83, hitTest = 0x84, topEdge = 12, topLeft = 13, topRight = 14;
            if (integratedCaption && message.Msg == calculateSize && message.WParam != IntPtr.Zero)
            {
                int top = Marshal.ReadInt32(message.LParam, 4);
                int bottom = Marshal.ReadInt32(message.LParam, 12);
                base.WndProc(ref message);
                WindowCaption.ExtendClientArea(ref message, top, bottom);
                return;
            }
            base.WndProc(ref message);
            if (integratedCaption && message.Msg == hitTest)
            {
                var point = PointToClient(new Point(unchecked((int)message.LParam.ToInt64())));
                if (point.Y < Padding.Top && !WindowCaption.IsZoomed(Handle))
                    message.Result = (IntPtr)(point.X < 0 ? topLeft : point.X >= ClientSize.Width ? topRight : topEdge);
            }
        }

        private void UpdateResizeEdge()
        {
            // Leave a native hit target above the child WebView when restored.
            int edge = integratedCaption && !maximized ? Math.Max(1, DeviceDpi / 24) : 0;
            Padding = new Padding(0, edge, 0, 0);
        }

        private void SendCaptionState()
        {
            if (!integratedCaption || closing || view.IsDisposed) return;
            view.CoreWebView2?.PostWebMessageAsString(maximized ? "window:maximized" : "window:normal");
        }

        private void ReceiveCaptionMessage(object sender, CoreWebView2WebMessageReceivedEventArgs message)
        {
            if (closing || !Uri.TryCreate(message.Source, UriKind.Absolute, out var source) ||
                source.Scheme != "http" || source.Host != "127.0.0.1" || source.Port != port ||
                source.AbsolutePath != "/" || source.UserInfo.Length != 0 || source.Query.Length != 0) return;

            var value = message.WebMessageAsJson;
            switch (value)
            {
                case "\"caption:dark\"":
                case "\"caption:light\"":
                    dark = value == "\"caption:dark\"";
                    BackColor = WindowCaption.CanvasColor(dark);
                    if (!view.IsDisposed) view.DefaultBackgroundColor = BackColor;
                    WindowCaption.Apply(Handle, dark);
                    break;
                case "\"window:ready\"" when supportsDrag:
                    if (!integratedCaption)
                    {
                        integratedCaption = true;
                        if (!WindowCaption.RefreshFrame(Handle)) integratedCaption = false;
                        UpdateResizeEdge();
                    }
                    SendCaptionState();
                    break;
                case "\"window:minimize\"" when integratedCaption:
                    WindowState = FormWindowState.Minimized;
                    break;
                case "\"window:toggle\"" when integratedCaption:
                    WindowState = maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                    break;
                case "\"window:close\"" when integratedCaption:
                    BeginInvoke(new Action(Close));
                    break;
            }
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            if (loaded && WindowState != FormWindowState.Minimized)
            {
                bool next = WindowState == FormWindowState.Maximized;
                if (maximized == next) return;
                maximized = next;
                UpdateResizeEdge();
                SendCaptionState();
            }
        }

        protected override void OnDpiChanged(DpiChangedEventArgs e)
        {
            MinimumSize = WindowPlacement.Minimum(Screen.FromRectangle(e.SuggestedRectangle).WorkingArea, e.DeviceDpiNew);
            base.OnDpiChanged(e);
            UpdateResizeEdge();
        }

        protected override void OnSystemColorsChanged(EventArgs e)
        {
            base.OnSystemColorsChanged(e);
            if (loaded && !closing) WindowCaption.Apply(Handle, dark);
        }

        private void AttachView()
        {
            view.Dock = DockStyle.Fill;
            view.DefaultBackgroundColor = BackColor;
            Controls.Add(view);
        }

        private void ReplacePendingView()
        {
            Program.Diagnostic("retrying stalled view");
            var previous = view;
            view = new WebView2();
            Controls.Remove(previous);
            previous.Dispose();
            AttachView();
        }

        private async Task InitializeViewAsync()
        {
            var pending = view;
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "CoBun", "WebView2");
            var environment = await CoreWebView2Environment.CreateAsync(null, profile);
            if (closing || pending != view || pending.IsDisposed) return;
            Program.Diagnostic("creating view");
            await pending.EnsureCoreWebView2Async(environment);
        }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            try
            {
                Program.Diagnostic("starting service");
                var url = await StartService();
                Program.Diagnostic("service ready");
                if (closing) return;
                await ViewStartup.OpenAsync(InitializeViewAsync, ReplacePendingView,
                    TimeSpan.FromSeconds(18), closed.Token);
                if (closing) return;
                var web = view.CoreWebView2;
                web.Settings.AreDevToolsEnabled = false;
                web.Settings.AreHostObjectsAllowed = false;
                web.Settings.UserAgent += " CoBunWindows/1";
                try
                {
                    web.Settings.IsNonClientRegionSupportEnabled = true;
                    supportsDrag = true;
                }
                catch (NotImplementedException) { /* Older WebView2 retains the system caption. */ }
                web.WebMessageReceived += ReceiveCaptionMessage;
                web.Settings.IsStatusBarEnabled = false;
                web.Settings.AreDefaultContextMenusEnabled = false;
                web.Settings.AreBrowserAcceleratorKeysEnabled = false;
                web.WebResourceResponseReceived += WatchWorkspaceResponse;
                web.NavigationStarting += Navigate;
                web.NewWindowRequested += (sender, args) =>
                {
                    args.Handled = true;
                    if (args.IsUserInitiated) OpenExternal(args.Uri);
                };
                web.NavigationCompleted += (sender, args) =>
                {
                    Program.Diagnostic(args.IsSuccess ? "ready " + port : "navigation " + args.WebErrorStatus);
                    if (args.IsSuccess) view.Focus();
                    else if (args.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) Fail();
                };
                web.ProcessFailed += (sender, args) =>
                {
                    if (args.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                        args.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) Fail();
                };
                port = url.Port;
                Program.Diagnostic("navigating");
                web.Navigate(url.AbsoluteUri);
            }
            catch (WebView2RuntimeNotFoundException error) { Fail(true, error); }
            catch (Exception error) { Fail(error: error); }
        }

        // The same private ready pipe and desktop PID lifecycle are used on macOS.
        private async Task<Uri> StartService()
        {
            var chat = Path.Combine(Environment.GetEnvironmentVariable("USERPROFILE"), ".cobun", "chats");
            Directory.CreateDirectory(chat);
            var cli = Path.Combine(runtime, @"node_modules\@cobun-oven\cobun\dist\index.js");
            var launch = Path.Combine(Application.StartupPath, "launch.mjs");
            var start = new ProcessStartInfo(Path.Combine(runtime, "node.exe"), $"\"{launch}\" \"{cli}\"")
            {
                WorkingDirectory = chat,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            start.EnvironmentVariables["PATH"] = runtime + ";" + start.EnvironmentVariables["PATH"];
            start.EnvironmentVariables["COBUN_WINDOWS_DESKTOP"] = "1";
            start.EnvironmentVariables["COBUN_DESKTOP_HOST_PID"] = Process.GetCurrentProcess().Id.ToString();
            service = Process.Start(start);
            // A GUI process may have no standard error handle for the Node IPC child.
            // Drain diagnostics without exposing local paths or authentication data.
            service.BeginErrorReadLine();
            var ready = service.StandardOutput.ReadLineAsync();
            if (await Task.WhenAny(ready, Task.Delay(45000)) != ready) throw new TimeoutException();
            var line = await ready;
            if (!closing)
            {
                try { service.StandardOutput.Close(); }
                catch (IOException) { }
                catch (InvalidOperationException) { }
                catch (ObjectDisposedException) { }
            }
            if (line == null || line.Length < 3 || line[0] != '"' || line[line.Length - 1] != '"' ||
                !Handoff(line.Substring(1, line.Length - 2), out var url)) throw new InvalidDataException();
            return url;
        }

        private static bool Handoff(string value, out Uri uri)
        {
            uri = null;
            return value != null && value.Length <= 180 &&
                Regex.IsMatch(value, @"\Ahttp://127\.0\.0\.1:[1-9][0-9]{0,4}/#token=[A-Za-z0-9_-]{32,128}\z") &&
                Uri.TryCreate(value, UriKind.Absolute, out uri);
        }

        [DataContract]
        private sealed class WorkspaceResponse
        {
            [DataMember(Name = "url")]
            public string Url { get; set; }
        }

        // Only a response from the current service can authorize a different workspace origin.
        private async void WatchWorkspaceResponse(object sender, CoreWebView2WebResourceResponseReceivedEventArgs args)
        {
            if (args.Request.Method != "POST" || !Uri.TryCreate(args.Request.Uri, UriKind.Absolute, out var uri)
                || uri.Scheme != "http" || uri.Host != "127.0.0.1" || uri.Port != port) return;
            if (uri.AbsolutePath != "/api/project" && uri.AbsolutePath != "/api/windows-update") return;
            var status = args.Response.StatusCode;
            Program.Diagnostic("handoff response " + status);
            if (status != (uri.AbsolutePath == "/api/project" ? 202 : 200)) return;
            try
            {
                using (var body = await args.Response.GetContentAsync())
                {
                    if (body == null) return;
                    var serializer = new DataContractJsonSerializer(typeof(WorkspaceResponse));
                    var result = (WorkspaceResponse)serializer.ReadObject(body);
                    if (closing || uri.Port != port || !Handoff(result?.Url, out var next)) return;
                    port = next.Port;
                    view.CoreWebView2.Navigate(next.AbsoluteUri);
                }
            }
            catch (Exception error) { Program.Diagnostic("invalid handoff", error); }
        }

        private void Navigate(object sender, CoreWebView2NavigationStartingEventArgs args)
        {
            if (Uri.TryCreate(args.Uri, UriKind.Absolute, out var target) &&
                target.Scheme == "http" && target.Host == "127.0.0.1" && target.Port == port &&
                target.UserInfo.Length == 0 && target.AbsolutePath == "/" && target.Query.Length == 0)
            {
                // A handoff can load an older shell without the caption handshake.
                if (integratedCaption && !closing)
                {
                    integratedCaption = false;
                    UpdateResizeEdge();
                    WindowCaption.RefreshFrame(Handle);
                }
                return;
            }
            // A page-initiated port change is blocked. The authenticated response above
            // performs the handoff even if the originating gesture was a button click.
            args.Cancel = true;
            if (args.IsUserInitiated && !args.IsRedirected) OpenExternal(args.Uri);
        }

        private static void OpenExternal(string value)
        {
            if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
                (uri.Scheme != "https" && uri.Scheme != "http") || uri.UserInfo.Length != 0 ||
                uri.Fragment.StartsWith("#token=", StringComparison.OrdinalIgnoreCase)) return;
            try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); }
            catch (System.ComponentModel.Win32Exception) { /* No registered link handler. */ }
        }

        private void Fail(bool missingRuntime = false, Exception error = null)
        {
            if (closing) return;
            closing = true;
            Environment.ExitCode = 1;
            Program.Diagnostic("workspace failed", error);
            BeginInvoke(new Action(() =>
            {
                var message = missingRuntime
                    ? (Program.Chinese ? "缺少 WebView2 运行时，请联网后重新运行安装程序。" :
                        "WebView2 Runtime is missing. Connect to the internet and run Setup again.")
                    : (Program.Chinese ? "工作区无法打开。请重启 CoBun，或重新运行安装程序。" :
                        "Could not open the workspace. Restart CoBun or run Setup again.");
                MessageBox.Show(this, message, "CoBun", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }));
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            if (loaded && !closing)
                WindowPlacement.Save(WindowState == FormWindowState.Normal ? Size : RestoreBounds.Size,
                    DeviceDpi, WindowState == FormWindowState.Minimized ? maximized : WindowState == FormWindowState.Maximized);
            closing = true;
            closed.Cancel();
            closed.Dispose();
            activation.Dispose();
            service?.Dispose();
            base.OnFormClosed(e);
        }
    }
}
