using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class MooreWindowStream {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    public struct WINDOWPLACEMENT {
        public int length; public int flags; public int showCmd;
        public POINT ptMinPosition; public POINT ptMaxPosition; public RECT rcNormalPosition;
    }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
    [DllImport("user32.dll")] public static extern IntPtr ChildWindowFromPointEx(IntPtr hWndParent, POINT pt, uint uFlags);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr hWnd);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    const uint WM_MOUSEMOVE = 0x0200;
    const uint WM_LBUTTONDOWN = 0x0201;
    const uint WM_LBUTTONUP = 0x0202;
    const uint WM_RBUTTONDOWN = 0x0204;
    const uint WM_RBUTTONUP = 0x0205;
    const uint WM_MOUSEWHEEL = 0x020A;
    const uint WM_KEYDOWN = 0x0100;
    const uint WM_KEYUP = 0x0101;
    const uint WM_CHAR = 0x0102;

    const int MaxConcurrentStreams = 4;
    static readonly Regex LoopbackOriginRe = new Regex(@"^(https?)://(127\.0\.0\.1|localhost|\[::1\])(?::([1-9][0-9]{0,4}))?$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    static IntPtr gTarget = IntPtr.Zero;
    static IntPtr gLastChild = IntPtr.Zero;
    static volatile bool gRunning = true;
    static string gToken = "";
    static int gActiveStreams = 0;

    static IntPtr MakeLParam(int low, int high) {
        return (IntPtr)((high << 16) | (low & 0xFFFF));
    }

    static string WindowTitle(IntPtr hwnd) {
        StringBuilder sb = new StringBuilder(512);
        GetWindowText(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    static string WindowClass(IntPtr hwnd) {
        StringBuilder sb = new StringBuilder(256);
        GetClassName(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    static string JsonEscape(string s) {
        StringBuilder sb = new StringBuilder();
        foreach (char c in s) {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 32) sb.Append(' ');
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static bool IsStrictLoopbackOrigin(string origin) {
        if (string.IsNullOrEmpty(origin)) return false;
        Match m = LoopbackOriginRe.Match(origin);
        if (!m.Success) return false;
        if (m.Groups[3].Success) {
            int portNum;
            if (!int.TryParse(m.Groups[3].Value, out portNum) || portNum < 1 || portNum > 65535) return false;
        }
        return true;
    }

    static string GenerateToken() {
        byte[] data = new byte[24];
        using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider()) {
            rng.GetBytes(data);
        }
        StringBuilder sb = new StringBuilder(data.Length * 2);
        for (int i = 0; i < data.Length; i++) sb.Append(data[i].ToString("x2"));
        return sb.ToString();
    }

    static bool TokensMatch(string provided, string expected) {
        if (string.IsNullOrEmpty(provided) || string.IsNullOrEmpty(expected)) return false;
        if (provided.Length != expected.Length) return false;
        int diff = 0;
        for (int i = 0; i < provided.Length; i++) diff |= provided[i] ^ expected[i];
        return diff == 0;
    }

    static string TokenFromRequest(Dictionary<string, string> headers, Dictionary<string, string> query) {
        string token;
        if (headers.TryGetValue("X-Moore-Token", out token) && !string.IsNullOrEmpty(token)) return token;
        if (query.TryGetValue("token", out token) && !string.IsNullOrEmpty(token)) return token;
        return "";
    }

    static bool TryGetClientGeometry(IntPtr hwnd, out RECT windowRect, out RECT clientRect, out POINT clientScreenOrigin) {
        windowRect = new RECT();
        clientRect = new RECT();
        clientScreenOrigin = new POINT();
        if (!GetWindowRect(hwnd, out windowRect)) return false;
        if (!GetClientRect(hwnd, out clientRect)) return false;
        if (!ClientToScreen(hwnd, ref clientScreenOrigin)) return false;
        return (clientRect.Right - clientRect.Left) > 0 && (clientRect.Bottom - clientRect.Top) > 0;
    }

    sealed class HttpRequest {
        public string Method = "";
        public string Target = "";
        public Dictionary<string, string> Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        public byte[] Body = new byte[0];
    }

    static HttpRequest ReadRequest(NetworkStream stream, out bool tooLarge) {
        tooLarge = false;
        StringBuilder header = new StringBuilder();
        byte[] buf = new byte[4096];
        byte[] leftover = new byte[0];
        string headerText = null;
        while (headerText == null) {
            int n = stream.Read(buf, 0, buf.Length);
            if (n <= 0) return null;
            string chunk = Encoding.ASCII.GetString(buf, 0, n);
            header.Append(chunk);
            string hs = header.ToString();
            int idx = hs.IndexOf("\r\n\r\n");
            if (idx >= 0) {
                headerText = hs.Substring(0, idx);
                int bodyStart = idx + 4 - (hs.Length - n);
                if (bodyStart < 0) bodyStart = 0;
                if (bodyStart < n) {
                    leftover = new byte[n - bodyStart];
                    Array.Copy(buf, bodyStart, leftover, 0, leftover.Length);
                }
                break;
            }
            if (header.Length > 65536) return null;
        }
        string[] lines = headerText.Split(new[] { "\r\n" }, StringSplitOptions.None);
        if (lines.Length == 0) return null;
        string[] parts = lines[0].Split(' ');
        if (parts.Length < 2) return null;
        HttpRequest req = new HttpRequest();
        req.Method = parts[0];
        req.Target = parts[1];
        for (int i = 1; i < lines.Length; i++) {
            int colon = lines[i].IndexOf(':');
            if (colon > 0) req.Headers[lines[i].Substring(0, colon).Trim()] = lines[i].Substring(colon + 1).Trim();
        }
        int contentLength = 0;
        string cl;
        if (req.Headers.TryGetValue("Content-Length", out cl)) int.TryParse(cl, out contentLength);
        if (contentLength < 0 || contentLength > 1048576) {
            tooLarge = true;
            return req;
        }
        if (contentLength > 0) {
            req.Body = new byte[contentLength];
            int have = Math.Min(leftover.Length, contentLength);
            if (have > 0) Array.Copy(leftover, 0, req.Body, 0, have);
            while (have < contentLength) {
                int n = stream.Read(req.Body, have, contentLength - have);
                if (n <= 0) return null;
                have += n;
            }
        }
        return req;
    }

    static List<IntPtr> ListWindowHandles() {
        List<IntPtr> list = new List<IntPtr>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr lParam) {
            if (!IsWindowVisible(hwnd)) return true;
            string title = WindowTitle(hwnd);
            if (title.Length == 0) return true;
            list.Add(hwnd);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    static string TargetsJson() {
        StringBuilder sb = new StringBuilder();
        sb.Append("[");
        bool first = true;
        foreach (IntPtr hwnd in ListWindowHandles()) {
            RECT rc; GetWindowRect(hwnd, out rc);
            uint pid; GetWindowThreadProcessId(hwnd, out pid);
            string procName = "";
            try { procName = Process.GetProcessById((int)pid).ProcessName; } catch { }
            if (!first) sb.Append(",");
            first = false;
            sb.Append("{\"hwnd\":").Append(hwnd.ToInt64());
            sb.Append(",\"pid\":").Append(pid);
            sb.Append(",\"process\":\"").Append(JsonEscape(procName)).Append("\"");
            sb.Append(",\"class\":\"").Append(JsonEscape(WindowClass(hwnd))).Append("\"");
            sb.Append(",\"title\":\"").Append(JsonEscape(WindowTitle(hwnd))).Append("\"");
            sb.Append(",\"width\":").Append(rc.Right - rc.Left).Append(",\"height\":").Append(rc.Bottom - rc.Top);
            sb.Append("}");
        }
        sb.Append("]");
        return sb.ToString();
    }

    static ImageCodecInfo JpegCodec() {
        foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders()) {
            if (codec.FormatID == ImageFormat.Jpeg.Guid) return codec;
        }
        return null;
    }

    static byte[] CaptureFrame(IntPtr hwnd, int maxWidth, long quality) {
        RECT wr, cr;
        POINT clientOrigin;
        if (!TryGetClientGeometry(hwnd, out wr, out cr, out clientOrigin)) return null;
        int cw = cr.Right - cr.Left;
        int ch = cr.Bottom - cr.Top;
        int ww = wr.Right - wr.Left;
        int wh = wr.Bottom - wr.Top;
        if (cw <= 0 || ch <= 0 || cw > 6000 || ch > 6000) return null;
        using (Bitmap client = new Bitmap(cw, ch, PixelFormat.Format32bppArgb)) {
            bool captured = false;
            if (ww > 0 && wh > 0 && ww <= 6000 && wh <= 6000) {
                int offX = clientOrigin.X - wr.Left;
                int offY = clientOrigin.Y - wr.Top;
                if (offX >= 0 && offY >= 0 && offX + cw <= ww && offY + ch <= wh) {
                    using (Bitmap full = new Bitmap(ww, wh, PixelFormat.Format32bppArgb)) {
                        try {
                            using (Graphics g = Graphics.FromImage(full)) {
                                IntPtr hdc = g.GetHdc();
                                try { captured = PrintWindow(hwnd, hdc, 2); }
                                finally { g.ReleaseHdc(hdc); }
                            }
                        } catch { captured = false; }
                        if (captured) {
                            try {
                                using (Graphics g = Graphics.FromImage(client)) {
                                    g.DrawImage(full, new Rectangle(0, 0, cw, ch), new Rectangle(offX, offY, cw, ch), GraphicsUnit.Pixel);
                                }
                            } catch { captured = false; }
                        }
                    }
                }
            }
            if (!captured) {
                try {
                    using (Graphics g = Graphics.FromImage(client)) {
                        g.CopyFromScreen(clientOrigin.X, clientOrigin.Y, 0, 0, new Size(cw, ch), CopyPixelOperation.SourceCopy);
                    }
                } catch { return null; }
            }
            Bitmap output = client;
            if (maxWidth > 0 && cw > maxWidth) {
                int nh = (int)Math.Round((double)ch * maxWidth / cw);
                if (nh < 1) nh = 1;
                Bitmap scaled = new Bitmap(maxWidth, nh, PixelFormat.Format32bppArgb);
                using (Graphics g = Graphics.FromImage(scaled)) {
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                    g.DrawImage(client, 0, 0, maxWidth, nh);
                }
                output = scaled;
            }
            try {
                using (MemoryStream ms = new MemoryStream()) {
                    ImageCodecInfo codec = JpegCodec();
                    if (codec != null) {
                        EncoderParameters ep = new EncoderParameters(1);
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                        output.Save(ms, codec, ep);
                    } else {
                        output.Save(ms, ImageFormat.Jpeg);
                    }
                    byte[] bytes = ms.ToArray();
                    if (!object.ReferenceEquals(output, client)) output.Dispose();
                    return bytes;
                }
            } catch {
                if (!object.ReferenceEquals(output, client)) output.Dispose();
                return null;
            }
        }
    }

    static IntPtr ChildAtClientPoint(IntPtr top, int clientX, int clientY) {
        IntPtr current = top;
        POINT pt;
        pt.X = clientX;
        pt.Y = clientY;
        for (int depth = 0; depth < 16; depth++) {
            IntPtr child = ChildWindowFromPointEx(current, pt, 7);
            if (child == IntPtr.Zero || child == current) break;
            POINT screen = pt;
            ClientToScreen(current, ref screen);
            POINT local = screen;
            ScreenToClient(child, ref local);
            pt = local;
            current = child;
        }
        return current;
    }

    static bool EnsureForeground() {
        if (IsIconic(gTarget)) ShowWindow(gTarget, 9);
        if (GetForegroundWindow() == gTarget) return true;
        IntPtr fg = GetForegroundWindow();
        uint fgPid;
        uint fgThread = GetWindowThreadProcessId(fg, out fgPid);
        uint curThread = GetCurrentThreadId();
        bool attached = AttachThreadInput(curThread, fgThread, true);
        try {
            BringWindowToTop(gTarget);
            SetForegroundWindow(gTarget);
            SetFocus(gTarget);
        } finally {
            if (attached) AttachThreadInput(curThread, fgThread, false);
        }
        return GetForegroundWindow() == gTarget;
    }

    static void PostMouse(string action, double fx, double fy, string button, int delta, bool drag) {
        RECT cr;
        if (!GetClientRect(gTarget, out cr)) return;
        int cw = cr.Right - cr.Left;
        int ch = cr.Bottom - cr.Top;
        int x = (int)Math.Round(Math.Max(0.0, Math.Min(1.0, fx)) * Math.Max(cw - 1, 0));
        int y = (int)Math.Round(Math.Max(0.0, Math.Min(1.0, fy)) * Math.Max(ch - 1, 0));
        IntPtr child = ChildAtClientPoint(gTarget, x, y);
        if (action == "down" || action == "move") gLastChild = child;
        POINT sp; sp.X = x; sp.Y = y; ClientToScreen(gTarget, ref sp);
        POINT local = sp; ScreenToClient(child, ref local);
        IntPtr lp = MakeLParam(local.X, local.Y);
        if (action == "move" && !drag) {
            PostMessage(child, WM_MOUSEMOVE, IntPtr.Zero, lp);
            return;
        }
        if (action == "move" && drag) {
            EnsureForeground();
            SetCursorPos(sp.X, sp.Y);
            return;
        }
        bool foreground = EnsureForeground();
        if (foreground) {
            SetCursorPos(sp.X, sp.Y);
            Thread.Sleep(15);
            if (action == "down") mouse_event(button == "right" ? 0x0008u : 0x0002u, 0, 0, 0, UIntPtr.Zero);
            else if (action == "up") mouse_event(button == "right" ? 0x0010u : 0x0004u, 0, 0, 0, UIntPtr.Zero);
            else if (action == "wheel") mouse_event(0x0800u, 0, 0, (uint)(delta > 0 ? 120 : -120), UIntPtr.Zero);
            return;
        }
        if (action == "down") {
            uint msg = button == "right" ? WM_RBUTTONDOWN : WM_LBUTTONDOWN;
            PostMessage(child, msg, (IntPtr)(button == "right" ? 2 : 1), lp);
        } else if (action == "up") {
            uint msg = button == "right" ? WM_RBUTTONUP : WM_LBUTTONUP;
            PostMessage(child, msg, IntPtr.Zero, lp);
        } else if (action == "wheel") {
            PostMessage(child, WM_MOUSEWHEEL, (IntPtr)((delta > 0 ? 120 : -120) << 16), (IntPtr)((sp.Y << 16) | (sp.X & 0xFFFF)));
        }
    }

    static int VirtualKey(string key) {
        if (key == "Enter") return 0x0D;
        if (key == "Tab") return 0x09;
        if (key == "Backspace") return 0x08;
        if (key == "Escape") return 0x1B;
        if (key == "Delete") return 0x2E;
        if (key == "ArrowUp") return 0x26;
        if (key == "ArrowDown") return 0x28;
        if (key == "ArrowLeft") return 0x25;
        if (key == "ArrowRight") return 0x27;
        if (key == "Home") return 0x24;
        if (key == "End") return 0x23;
        if (key == "PageUp") return 0x21;
        if (key == "PageDown") return 0x22;
        if (key == " ") return 0x20;
        if (key.Length == 1) return (int)Char.ToUpperInvariant(key[0]);
        return 0;
    }

    static void PostKey(string key, string action) {
        IntPtr target = gLastChild != IntPtr.Zero ? gLastChild : gTarget;
        int vk = VirtualKey(key);
        if (vk == 0) return;
        if (EnsureForeground()) {
            keybd_event((byte)vk, 0, action == "up" ? 2u : 0u, UIntPtr.Zero);
            return;
        }
        IntPtr lp = (IntPtr)(1 | (vk << 16));
        PostMessage(target, action == "up" ? WM_KEYUP : WM_KEYDOWN, (IntPtr)vk, lp);
    }

    static void PostText(string text) {
        IntPtr target = gLastChild != IntPtr.Zero ? gLastChild : gTarget;
        foreach (char c in text) {
            PostMessage(target, WM_CHAR, (IntPtr)(int)c, (IntPtr)1);
        }
    }

    static Dictionary<string, string> ParseQuery(string query) {
        Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrEmpty(query)) return map;
        foreach (string pair in query.Split('&')) {
            int eq = pair.IndexOf('=');
            string k = eq >= 0 ? pair.Substring(0, eq) : pair;
            string v = eq >= 0 ? pair.Substring(eq + 1) : "";
            map[Uri.UnescapeDataString(k.Replace('+', ' '))] = Uri.UnescapeDataString(v.Replace('+', ' '));
        }
        return map;
    }

    static string Q(Dictionary<string, string> q, string key, string fallback) {
        string v;
        return q.TryGetValue(key, out v) ? v : fallback;
    }

    static double QDouble(Dictionary<string, string> q, string key, double fallback) {
        double v;
        return double.TryParse(Q(q, key, ""), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out v) ? v : fallback;
    }

    static string ReasonPhrase(int code) {
        switch (code) {
            case 200: return "OK";
            case 400: return "Bad Request";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 413: return "Payload Too Large";
            case 500: return "Internal Server Error";
            case 503: return "Service Unavailable";
            default: return "Error";
        }
    }

    static void WriteResponse(NetworkStream stream, int code, string contentType, byte[] body, bool close, string allowMethod = null) {
        StringBuilder head = new StringBuilder();
        head.Append("HTTP/1.1 ").Append(code).Append(' ').Append(ReasonPhrase(code)).Append("\r\n");
        head.Append("Content-Type: ").Append(contentType).Append("\r\n");
        head.Append("Content-Length: ").Append(body.Length).Append("\r\n");
        head.Append("Cache-Control: no-store\r\n");
        head.Append("X-Content-Type-Options: nosniff\r\n");
        if (allowMethod != null) head.Append("Allow: ").Append(allowMethod).Append("\r\n");
        if (close) head.Append("Connection: close\r\n");
        head.Append("\r\n");
        byte[] hb = Encoding.ASCII.GetBytes(head.ToString());
        stream.Write(hb, 0, hb.Length);
        if (body.Length > 0) stream.Write(body, 0, body.Length);
        stream.Flush();
    }

    static void HandleStream(TcpClient client, int fps, int maxWidth, int quality) {
        NetworkStream stream = client.GetStream();
        string head = "HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
        byte[] hb = Encoding.ASCII.GetBytes(head);
        stream.Write(hb, 0, hb.Length);
        stream.Flush();
        int delay = Math.Max(15, 1000 / Math.Max(1, fps));
        try {
            while (gRunning) {
                if (client.Client.Poll(0, SelectMode.SelectRead) && client.Client.Available == 0) break;
                byte[] jpeg = CaptureFrame(gTarget, maxWidth, quality);
                if (jpeg == null) { Thread.Sleep(delay); continue; }
                string part = "--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + jpeg.Length + "\r\n\r\n";
                byte[] pb = Encoding.ASCII.GetBytes(part);
                stream.Write(pb, 0, pb.Length);
                stream.Write(jpeg, 0, jpeg.Length);
                stream.Write(Encoding.ASCII.GetBytes("\r\n"), 0, 2);
                stream.Flush();
                Thread.Sleep(delay);
            }
        } catch { }
    }

    static void HandleClient(TcpClient client, string htmlPath, int fps, int maxWidth, int quality) {
        try {
            using (client) {
                client.ReceiveTimeout = 5000;
                client.SendTimeout = 10000;
                NetworkStream stream = client.GetStream();
                bool tooLarge;
                HttpRequest req = ReadRequest(stream, out tooLarge);
                if (req == null) return;
                if (tooLarge) {
                    WriteResponse(stream, 413, "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"request too large\"}"), true);
                    return;
                }
                string origin;
                if (req.Headers.TryGetValue("Origin", out origin) && !IsStrictLoopbackOrigin(origin)) {
                    WriteResponse(stream, 403, "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"forbidden origin\"}"), true);
                    return;
                }
                string path = req.Target;
                int qIndex = path.IndexOf('?');
                string query = qIndex >= 0 ? path.Substring(qIndex + 1) : "";
                string route = qIndex >= 0 ? path.Substring(0, qIndex) : path;
                Dictionary<string, string> q = ParseQuery(query);
                if (req.Body.Length > 0) {
                    Dictionary<string, string> bodyParams = ParseQuery(Encoding.UTF8.GetString(req.Body));
                    foreach (KeyValuePair<string, string> pair in bodyParams) q[pair.Key] = pair.Value;
                }
                if (route == "/" || route == "/index.html") {
                    if (req.Method != "GET" && req.Method != "HEAD") {
                        WriteResponse(stream, 405, "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"method not allowed\"}"), true, "GET");
                        return;
                    }
                    string html = File.Exists(htmlPath) ? File.ReadAllText(htmlPath, Encoding.UTF8) : "<html><body>Moore Window Stream: index.html missing</body></html>";
                    html = html.Replace("__MOORE_TOKEN_VALUE__", gToken);
                    WriteResponse(stream, 200, "text/html; charset=utf-8", Encoding.UTF8.GetBytes(html), true);
                    return;
                }
                if (!TokensMatch(TokenFromRequest(req.Headers, q), gToken)) {
                    WriteResponse(stream, 403, "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"forbidden\"}"), true);
                    return;
                }
                if (route == "/stream.mjpg") {
                    if (req.Method != "GET") {
                        WriteResponse(stream, 405, "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"method not allowed\"}"), true, "GET");
                        return;
                    }
                    if (Interlocked.Increment(ref gActiveStreams) > MaxConcurrentStreams) {
                        Interlocked.Decrement(ref gActiveStreams);
                        WriteResponse(stream, 503, "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"too many concurrent streams\"}"), true);
                        return;
                    }
                    try { HandleStream(client, fps, maxWidth, quality); }
                    finally { Interlocked.Decrement(ref gActiveStreams); }
                    return;
                }
                if (route == "/targets") {
                    WriteResponse(stream, 200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(TargetsJson()), true);
                    return;
                }
                if (route == "/status") {
                    RECT wr, cr; POINT clientOrigin;
                    int cw = 0, ch = 0;
                    if (TryGetClientGeometry(gTarget, out wr, out cr, out clientOrigin)) {
                        cw = cr.Right - cr.Left;
                        ch = cr.Bottom - cr.Top;
                    }
                    string json = "{\"ok\":true,\"hwnd\":" + gTarget.ToInt64() + ",\"title\":\"" + JsonEscape(WindowTitle(gTarget)) +
                        "\",\"width\":" + Math.Max(0, cw) + ",\"height\":" + Math.Max(0, ch) + ",\"fps\":" + fps + "}";
                    WriteResponse(stream, 200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(json), true);
                    return;
                }
                if (route == "/frame.png") {
                    byte[] jpeg = CaptureFrame(gTarget, maxWidth, quality);
                    if (jpeg == null) { WriteResponse(stream, 500, "application/json", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"capture failed\"}"), true); return; }
                    WriteResponse(stream, 200, "image/jpeg", jpeg, true);
                    return;
                }
                if (route == "/select") {
                    if (req.Method != "POST") {
                        WriteResponse(stream, 405, "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"method not allowed\"}"), true, "POST");
                        return;
                    }
                    long selected;
                    if (long.TryParse(Q(q, "hwnd", "0"), out selected) && selected != 0) {
                        gTarget = new IntPtr(selected);
                        gLastChild = gTarget;
                    }
                    WriteResponse(stream, 200, "application/json", Encoding.UTF8.GetBytes("{\"ok\":true,\"hwnd\":" + gTarget.ToInt64() + "}"), true);
                    return;
                }
                if (route == "/input") {
                    if (req.Method != "POST") {
                        WriteResponse(stream, 405, "application/json; charset=utf-8", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"method not allowed\"}"), true, "POST");
                        return;
                    }
                    string type = Q(q, "type", "");
                    if (type == "mouse") {
                        PostMouse(Q(q, "action", "move"), QDouble(q, "x", 0.5), QDouble(q, "y", 0.5), Q(q, "button", "left"), (int)QDouble(q, "delta", 0), Q(q, "drag", "0") == "1");
                    } else if (type == "key") {
                        PostKey(Q(q, "key", ""), Q(q, "action", "down"));
                    } else if (type == "text") {
                        PostText(Q(q, "value", ""));
                    } else if (type == "focus") {
                        SetForegroundWindow(gTarget);
                    }
                    WriteResponse(stream, 200, "application/json", Encoding.UTF8.GetBytes("{\"ok\":true}"), true);
                    return;
                }
                WriteResponse(stream, 404, "application/json", Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"not found\"}"), true);
            }
        } catch { }
    }

    static IntPtr ResolveTarget(string hwndArg, string pidArg) {
        long hwndValue;
        if (long.TryParse(hwndArg, out hwndValue) && hwndValue != 0) return new IntPtr(hwndValue);
        int pidValue;
        if (int.TryParse(pidArg, out pidValue) && pidValue > 0) {
            try {
                Process p = Process.GetProcessById(pidValue);
                if (p.MainWindowHandle != IntPtr.Zero) return p.MainWindowHandle;
            } catch { }
            foreach (IntPtr hwnd in ListWindowHandles()) {
                uint pid; GetWindowThreadProcessId(hwnd, out pid);
                if ((int)pid == pidValue) return hwnd;
            }
        }
        return IntPtr.Zero;
    }

    public static int Main(string[] args) {
        string htmlPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "index.html");
        if (args.Length > 0 && args[0] == "list") {
            Console.WriteLine(TargetsJson());
            return 0;
        }
        string mode = args.Length > 0 ? args[0] : "serve";
        if (mode != "serve") {
            Console.Error.WriteLine("usage: MooreWindowStream.exe list | serve --hwnd <hwnd> | serve --pid <pid> [--port 4185] [--fps 10] [--html <path>] [--max-width 1200] [--quality 60]");
            return 2;
        }
        int port = 4185;
        int fps = 10;
        int maxWidth = 1200;
        int quality = 60;
        string hwndArg = "", pidArg = "";
        for (int i = 1; i < args.Length; i++) {
            string a = args[i];
            string v = i + 1 < args.Length ? args[i + 1] : "";
            if (a == "--port") { int.TryParse(v, out port); i++; }
            else if (a == "--fps") { int.TryParse(v, out fps); i++; }
            else if (a == "--max-width") { int.TryParse(v, out maxWidth); i++; }
            else if (a == "--quality") { int.TryParse(v, out quality); i++; }
            else if (a == "--hwnd") { hwndArg = v; i++; }
            else if (a == "--pid") { pidArg = v; i++; }
            else if (a == "--html") { htmlPath = v; i++; }
        }
        gTarget = ResolveTarget(hwndArg, pidArg);
        if (gTarget == IntPtr.Zero) {
            Console.Error.WriteLine("target window not found");
            return 3;
        }
        gLastChild = gTarget;
        gToken = GenerateToken();
        TcpListener listener = new TcpListener(IPAddress.Loopback, port);
        listener.Start();
        int boundPort = ((IPEndPoint)listener.LocalEndpoint).Port;
        Console.WriteLine("MooreWindowStream listening on http://127.0.0.1:" + boundPort + "/ -> hwnd " + gTarget.ToInt64() + " (" + WindowTitle(gTarget) + ") token=" + gToken);
        Console.Out.Flush();
        while (gRunning) {
            TcpClient client = listener.AcceptTcpClient();
            Thread t = new Thread(delegate() { HandleClient(client, htmlPath, fps, maxWidth, quality); });
            t.IsBackground = true;
            t.Start();
        }
        return 0;
    }
}
