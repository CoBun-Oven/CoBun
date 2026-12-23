using Microsoft.Win32;
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security;
using System.Windows.Forms;

namespace CoBun
{
    internal static class WindowCaption
    {
        private const int DarkMode = 20, CaptionColor = 35, TextColor = 36;
        private const int SystemDefault = -1;
        private const string PersonalizeKey = @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr handle, int attribute, ref int value, int size);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

        [DllImport("user32.dll")]
        internal static extern bool IsZoomed(IntPtr window);

        // Exact Warm Porcelain --canvas (#fcfaf7 light / #191715 dark), matched with macOS and Linux.
        internal static Color CanvasColor(bool dark) =>
            dark ? Color.FromArgb(25, 23, 21) : Color.FromArgb(252, 250, 247);

        internal static bool PrefersDarkMode()
        {
            if (SystemInformation.HighContrast) return false;
            try
            {
                var value = Registry.GetValue(PersonalizeKey, "AppsUseLightTheme", 1);
                if (value is int lightTheme) return lightTheme == 0;
            }
            catch (SecurityException) { }
            catch (UnauthorizedAccessException) { }
            catch (IOException) { }
            return false;
        }

        internal static bool RefreshFrame(IntPtr handle)
        {
            const uint noSize = 1, noMove = 2, noZOrder = 4, noActivate = 16, frameChanged = 32;
            return SetWindowPos(handle, IntPtr.Zero, 0, 0, 0, 0, noSize | noMove | noZOrder | noActivate | frameChanged);
        }

        // Use the full top edge when restored so DWM cannot paint part of the
        // old caption. When maximized the invisible frame sits outside the monitor.
        internal static void ExtendClientArea(ref Message message, int top, int bottom)
        {
            int border = IsZoomed(message.HWnd) ? Math.Max(0, bottom - Marshal.ReadInt32(message.LParam, 12)) : 0;
            Marshal.WriteInt32(message.LParam, 4, top + border);
            message.Result = IntPtr.Zero;
        }

        internal static void Apply(IntPtr handle, bool dark)
        {
            // Match the system frame during startup and in fallback mode.
            var contrast = SystemInformation.HighContrast;
            int mode = dark && !contrast ? 1 : 0;
            int background = contrast ? SystemDefault : ColorTranslator.ToWin32(CanvasColor(dark));
            int foreground = contrast ? SystemDefault : ColorTranslator.ToWin32(
                dark ? Color.FromArgb(245, 241, 235) : Color.FromArgb(50, 46, 42));
            DwmSetWindowAttribute(handle, DarkMode, ref mode, sizeof(int));
            DwmSetWindowAttribute(handle, CaptionColor, ref background, sizeof(int));
            DwmSetWindowAttribute(handle, TextColor, ref foreground, sizeof(int));
        }
    }
}
