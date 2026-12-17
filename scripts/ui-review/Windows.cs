// Compiled alongside the locked desktop references on a disposable runner.
using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

class Review {
    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        var form = new Form { FormBorderStyle = FormBorderStyle.None, ClientSize = new Size(1200, 780) };
        // Hosted runners clamp top-level windows to their small desktop.
        // Give the WebView its own viewport even if the parent clips it.
        var view = new WebView2 { Size = new Size(1200, 780) };
        form.Controls.Add(view);
        form.Shown += async (sender, args) => {
            try {
                await view.EnsureCoreWebView2Async();
                var web = view.CoreWebView2;
                web.Settings.UserAgent += " CoBunWindows/1";
                while (true) {
                    var line = await System.Threading.Tasks.Task.Run(() => Console.ReadLine());
                    if (line == null) break;
                    var value = line.Substring(line.IndexOf(' ') + 1);
                    var ok = true;
                    if (line.StartsWith("open ")) web.Navigate(value);
                    else if (line.StartsWith("js ")) ok = await web.ExecuteScriptAsync(value) == "true";
                    else if (line.StartsWith("shot ")) {
                        using (var file = File.Create(value))
                            await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
                    } else throw new InvalidOperationException();
                    Console.WriteLine(ok ? "review:1" : "review:0");
                }
            } catch (Exception error) {
                Console.Error.WriteLine(error.GetType().Name);
                Environment.ExitCode = 1;
            }
            form.Close();
        };
        Application.Run(form);
    }
}
