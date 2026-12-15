using System;
using System.Drawing;
using System.Globalization;
using System.IO;

namespace CoBun
{
    // Persist normal dimensions in 96-DPI units. Always center on the active
    // monitor so an unplugged screen can never strand the app off screen.
    internal sealed class WindowPlacement
    {
        internal Rectangle Bounds { get; }
        internal bool Maximized { get; }

        private WindowPlacement(Rectangle bounds, bool maximized)
        {
            Bounds = bounds;
            Maximized = maximized;
        }

        private static int Pixels(int units, int dpi) => (int)Math.Round(units * (dpi / 96.0));
        internal static Size Minimum(Rectangle area, int dpi) =>
            new Size(Math.Min(area.Width, Pixels(680, dpi)), Math.Min(area.Height, Pixels(460, dpi)));

        internal static WindowPlacement Resolve(Rectangle area, int dpi, string saved)
        {
            var minimum = Minimum(area, dpi);
            var width = Math.Min(Pixels(1600, dpi), (int)Math.Round(area.Width * 0.90));
            var height = Math.Min(Pixels(1080, dpi), (int)Math.Round(area.Height * 0.92));
            var maximize = area.Width < Pixels(1152, dpi) || area.Height < Pixels(760, dpi);
            var parts = (saved ?? "").Split(',');
            if (parts.Length == 3 && (parts[2] == "0" || parts[2] == "1") &&
                int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out int w) &&
                int.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out int h) &&
                w >= 680 && w <= 32768 && h >= 460 && h <= 32768)
            {
                width = Pixels(w, dpi);
                height = Pixels(h, dpi);
                maximize = parts[2] == "1";
            }
            width = Math.Min(area.Width, Math.Max(minimum.Width, width));
            height = Math.Min(area.Height, Math.Max(minimum.Height, height));
            var bounds = new Rectangle(area.Left + (area.Width - width) / 2,
                area.Top + (area.Height - height) / 2, width, height);
            return new WindowPlacement(bounds, maximize);
        }

        private static string FileName => Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CoBun", "window-size");

        internal static WindowPlacement Load(Rectangle area, int dpi)
        {
            string saved = null;
            try
            {
                var file = new FileInfo(FileName);
                if (file.Exists && file.Length <= 32) saved = File.ReadAllText(file.FullName);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return Resolve(area, dpi, saved);
        }

        internal static void Save(Size size, int dpi, bool maximized)
        {
            if (size.IsEmpty || dpi <= 0) return;
            try
            {
                var path = FileName;
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                File.WriteAllText(path, string.Format(CultureInfo.InvariantCulture, "{0},{1},{2}",
                    Math.Round(size.Width * 96.0 / dpi), Math.Round(size.Height * 96.0 / dpi), maximized ? 1 : 0));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
