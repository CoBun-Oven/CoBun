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

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

        [DllImport("user32.dll")]
        private static extern bool IsZoomed(IntPtr window);

        internal static bool RefreshFrame(IntPtr handle)
        {
            const uint noSize = 1, noMove = 2, noZOrder = 4, noActivate = 16, frameChanged = 32;
            return SetWindowPos(handle, IntPtr.Zero, 0, 0, 0, 0, noSize | noMove | noZOrder | noActivate | frameChanged);
        }

        // Keep Windows' own resize margins on all four edges. WinForms has
        // already computed the other three sides in the first NCCALCSIZE rect.
        internal static void ExtendClientArea(ref Message message, int top, int bottom)
        {
            int border = Math.Max(0, bottom - Marshal.ReadInt32(message.LParam, 12));
            Marshal.WriteInt32(message.LParam, 4, top + border);
            message.Result = IntPtr.Zero;
        }

        internal static bool IsResizeEdge(IntPtr window, int y)
        {
            return !IsZoomed(window) && y < 0;
        }

        internal static void Apply(IntPtr handle, bool dark)
        {
            // Match the system frame during startup and in fallback mode.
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
