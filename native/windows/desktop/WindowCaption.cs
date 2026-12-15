using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace CoBun
{
    internal static class WindowCaption
    {
        private const int DarkMode = 20, CaptionColor = 35, TextColor = 36;
        private const int SystemDefault = -1;

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr handle, int attribute, ref int value, int size);

        internal static void Apply(IntPtr handle, bool dark)
        {
            // Keep the system frame, Snap layouts and high-contrast preferences.
            // Unsupported caption attributes leave the native Windows 10 defaults.
            var contrast = SystemInformation.HighContrast;
            int mode = dark && !contrast ? 1 : 0;
            int background = contrast ? SystemDefault : ColorTranslator.ToWin32(
                dark ? Color.FromArgb(25, 23, 21) : Color.FromArgb(252, 250, 247));
            int foreground = contrast ? SystemDefault : ColorTranslator.ToWin32(
                dark ? Color.FromArgb(245, 241, 235) : Color.FromArgb(50, 46, 42));
            DwmSetWindowAttribute(handle, DarkMode, ref mode, sizeof(int));
            DwmSetWindowAttribute(handle, CaptionColor, ref background, sizeof(int));
            DwmSetWindowAttribute(handle, TextColor, ref foreground, sizeof(int));
        }
    }
}
