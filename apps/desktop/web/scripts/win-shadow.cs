using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// A layered, mouse-transparent window immediately behind actor0. Drawing the
// shadow outside the app HWND keeps its client bounds, radius and hit targets
// unchanged. No taskbar button, no activation, no content copied from the app.
public static class WindowShadow {
    const uint NoActivate = 0x10, NoSize = 1, NoMove = 2, NoZOrder = 4;
    const uint Show = 0x40, Hide = 0x80;
    const uint Foreground = 3, Destroy = 0x8001, Reorder = 0x8004;
    const uint LocationChange = 0x800B, Cloaked = 0x8017, Uncloaked = 0x8018;
    const uint NextWindow = 2, OutOfContext = 0, SkipOwnProcess = 2;
    const int Layered = 0x80000, Transparent = 0x20, ToolWindow = 0x80, NoActivateStyle = 0x08000000;
    const int ExStyle = -20, Topmost = 8;
    const int Radius = 16; // --radius-window in styles.css
    const int Pad = 42, Offset = 9; // CSS px, scaled to the host monitor

    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Size { public int W, H; }
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size; public Rect Monitor, Work; public int Flags; }
    [StructLayout(LayoutKind.Sequential)] struct Blend { public byte Op, Flags, Opacity, Format; }
    [StructLayout(LayoutKind.Sequential)] struct BitmapInfo {
        public uint Size;
        public int Width, Height;
        public ushort Planes, Bits;
        public uint Compression, ImageSize;
        public int X, Y;
        public uint Used, Important;
    }
    delegate void WinEvent(IntPtr hook, uint type, IntPtr window, int obj, int child, uint thread, uint time);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int ex, string cls, string name, int style, int x, int y, int w, int h, IntPtr owner, IntPtr menu, IntPtr instance, IntPtr param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr w);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr w);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr w, uint command);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr w, int index);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr w, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr w);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEvent callback, uint pid, uint thread, uint flags);
    [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr w, int attr, out int value, int size);
    [DllImport("user32.dll", SetLastError = true)] static extern bool UpdateLayeredWindow(IntPtr w, IntPtr dst, ref Point at, ref Size size, IntPtr src, ref Point origin, int key, ref Blend blend, uint flags);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);

    public static void Run(IntPtr app, uint pid) {
        // Read and place window rects in physical pixels even on a mixed-DPI desktop.
        IntPtr previousDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            bool first;
            using (var instance = new System.Threading.Mutex(true, @"Local\actor0-shadow-" + app.ToInt64(), out first)) {
                if (first) new Tracker(app, pid).Run();
            }
        } finally { if (previousDpi != IntPtr.Zero) SetThreadDpiAwarenessContext(previousDpi); }
    }

    sealed class Tracker {
        readonly IntPtr app;
        readonly uint pid;
        readonly WinEvent onEvent;
        IntPtr shadow;
        int left, top, width, height;
        uint dpi;
        bool visible;

        public Tracker(IntPtr app, uint pid) { this.app = app; this.pid = pid; onEvent = OnEvent; }

        public void Run() {
            // Layered + transparent passes clicks through even over nonzero alpha.
            // TOOLWINDOW | NOACTIVATE keeps the helper out of taskbar and Alt-Tab.
            shadow = CreateWindowEx(Layered | Transparent | ToolWindow | NoActivateStyle, "STATIC", "", unchecked((int)0x80000000),
                0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (shadow == IntPtr.Zero) throw new Win32Exception();
            var bounds = SetWinEventHook(Destroy, Uncloaked, IntPtr.Zero, onEvent, pid, 0, OutOfContext | SkipOwnProcess);
            var activation = SetWinEventHook(Foreground, Foreground, IntPtr.Zero, onEvent, 0, 0, OutOfContext | SkipOwnProcess);
            // Most updates are window events; this covers missed shell
            // notifications and a host that dies abruptly.
            using (var timer = new Timer { Interval = 500 }) {
                timer.Tick += delegate { Sync(); };
                try { timer.Start(); Application.Run(); }
                finally {
                    if (bounds != IntPtr.Zero) UnhookWinEvent(bounds);
                    if (activation != IntPtr.Zero) UnhookWinEvent(activation);
                    DestroyWindow(shadow);
                }
            }
        }

        void OnEvent(IntPtr hook, uint type, IntPtr w, int obj, int child, uint thread, uint time) {
            if (type == Foreground || (w == app && obj == 0 && child == 0 &&
                (type <= Reorder || type == LocationChange || type >= Cloaked))) Sync();
        }

        void Sync() {
            try { Update(); }
            catch (Win32Exception ex) {
                // Decoration is optional: a rendering failure must not affect the app.
                Console.Error.WriteLine("actor0 window shadow: " + ex.Message);
                SetWindowPos(shadow, IntPtr.Zero, 0, 0, 0, 0, NoActivate | NoSize | NoMove | Hide | NoZOrder);
                Application.ExitThread();
            }
        }

        void Update() {
            uint actual;
            if (GetWindowThreadProcessId(app, out actual) == 0 || actual != pid) {
                Application.ExitThread();
                return;
            }
            Rect r;
            int cloak;
            if (!GetWindowRect(app, out r) || !IsWindowVisible(app) || IsIconic(app) || IsZoomed(app) ||
                (DwmGetWindowAttribute(app, 14, out cloak, 4) == 0 && cloak != 0) || CoversWorkArea(r)) {
                if (visible) SetWindowPos(shadow, IntPtr.Zero, 0, 0, 0, 0, NoActivate | NoSize | NoMove | Hide | NoZOrder);
                visible = false;
                return;
            }
            // The normal app client rect stays intact. The bitmap has room for the
            // entire falloff and fades to zero before the helper's edges.
            uint newDpi = GetDpiForWindow(app);
            double scale = (newDpi == 0 ? 96 : newDpi) / 96.0;
            int pad = (int)Math.Ceiling(Pad * scale);
            int x = r.L - pad, y = r.T - pad;
            int w = r.R - r.L + 2 * pad, h = r.B - r.T + 2 * pad;
            if (w != width || h != height || newDpi != dpi) {
                Draw(shadow, x, y, w, h, pad, scale);
                width = w; height = h; dpi = newDpi;
                left = x; top = y;
            }
            bool topmost = (GetWindowLong(app, ExStyle) & Topmost) != 0;
            bool bandChanged = topmost != ((GetWindowLong(shadow, ExStyle) & Topmost) != 0);
            if (bandChanged) {
                // Windows can reject insertion across the topmost boundary. Move
                // the hidden shadow into the same band before placing it behind.
                SetWindowPos(shadow, new IntPtr(topmost ? -1 : -2), 0, 0, 0, 0, NoActivate | NoSize | NoMove | Hide);
                visible = false;
            }
            IntPtr next = GetWindow(app, NextWindow);
            // Hidden shell/IME windows sometimes sit between two visible windows.
            for (int i = 0; i < 16 && next != IntPtr.Zero && !IsWindowVisible(next); i++)
                next = GetWindow(next, NextWindow);
            bool reorder = !visible || next != shadow;
            if (reorder || left != x || top != y) {
                uint flags = NoActivate | NoSize | Show | (reorder ? 0 : NoZOrder);
                if (SetWindowPos(shadow, app, x, y, 0, 0, flags)) {
                    left = x; top = y; visible = true;
                }
            }
        }

        bool CoversWorkArea(Rect r) {
            // The custom maximize button fills the work area without setting WS_MAXIMIZE.
            var screen = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            if (!GetMonitorInfo(MonitorFromWindow(app, 2), ref screen)) return false;
            Rect a = screen.Work;
            return r.L <= a.L && r.T <= a.T && r.R >= a.R && r.B >= a.B;
        }
    }

    static double Falloff(double distance, double blur) {
        double t = Math.Max(0, Math.Min(1, 0.5 - distance / blur));
        return t * t * (3 - 2 * t);
    }

    static double RoundedDistance(double x, double y, double halfW, double halfH, double radius) {
        double dx = Math.Abs(x) - halfW + radius, dy = Math.Abs(y) - halfH + radius;
        if (dx <= 0 || dy <= 0) return Math.Max(dx, dy) - radius;
        return Math.Sqrt(dx * dx + dy * dy) - radius;
    }

    static void Draw(IntPtr shadow, int x, int y, int width, int height, int pad, double scale) {
        var pixels = new int[checked(width * height)];
        double halfW = width / 2.0 - pad, halfH = height / 2.0 - pad;
        double radius = Radius * scale, offset = Offset * scale;
        // A short contact shadow plus a gentler, downward cast. Ignore the
        // rectangle that is guaranteed to sit under fully opaque app pixels.
        int inside = pad + (int)Math.Ceiling(radius);
        for (int row = 0; row < height; row++) {
            var cy = row + 0.5 - height / 2.0;
            for (int col = 0; col < width; col++) {
                if (row >= inside && row < height - inside && col == inside) col = width - inside;
                if (col >= width) break;
                double cx = col + 0.5 - width / 2.0;
                double ambient = 0.26 * Falloff(RoundedDistance(cx, cy, halfW, halfH, radius), 20 * scale);
                double cast = 0.40 * Falloff(RoundedDistance(cx, cy - offset, halfW, halfH, radius), 58 * scale);
                int alpha = (int)Math.Round(255 * (1 - (1 - ambient) * (1 - cast)));
                pixels[row * width + col] = alpha << 24; // premultiplied black
            }
        }
        var info = new BitmapInfo { Size = 40, Width = width, Height = -height, Planes = 1, Bits = 32 };
        IntPtr bits;
        IntPtr dc = CreateCompatibleDC(IntPtr.Zero);
        IntPtr bitmap = IntPtr.Zero;
        IntPtr previous = IntPtr.Zero;
        try {
            bits = IntPtr.Zero;
            if (dc == IntPtr.Zero) throw new Win32Exception();
            bitmap = CreateDIBSection(dc, ref info, 0, out bits, IntPtr.Zero, 0);
            if (bitmap == IntPtr.Zero) throw new Win32Exception();
            Marshal.Copy(pixels, 0, bits, pixels.Length);
            previous = SelectObject(dc, bitmap);
            if (previous == IntPtr.Zero || previous == new IntPtr(-1)) throw new Win32Exception();
            var at = new Point { X = x, Y = y };
            var size = new Size { W = width, H = height };
            var origin = new Point();
            var blend = new Blend { Opacity = 255, Format = 1 };
            if (!UpdateLayeredWindow(shadow, IntPtr.Zero, ref at, ref size, dc, ref origin, 0, ref blend, 2))
                throw new Win32Exception();
        } finally {
            if (previous != IntPtr.Zero && previous != new IntPtr(-1)) SelectObject(dc, previous);
            if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
            if (dc != IntPtr.Zero) DeleteDC(dc);
        }
    }
}
