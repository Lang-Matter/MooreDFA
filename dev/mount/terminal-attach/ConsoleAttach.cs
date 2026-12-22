using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class ConsoleAttach {
    [StructLayout(LayoutKind.Sequential)]
    public struct COORD { public short X; public short Y; }
    [StructLayout(LayoutKind.Sequential)]
    public struct SMALL_RECT { public short Left; public short Top; public short Right; public short Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    public struct CONSOLE_SCREEN_BUFFER_INFO {
        public COORD dwSize;
        public COORD dwCursorPosition;
        public ushort wAttributes;
        public SMALL_RECT srWindow;
        public COORD dwMaximumWindowSize;
    }
    [StructLayout(LayoutKind.Explicit)]
    public struct INPUT_RECORD {
        [FieldOffset(0)] public ushort EventType;
        [FieldOffset(4)] public int bKeyDown;
        [FieldOffset(8)] public ushort wRepeatCount;
        [FieldOffset(10)] public ushort wVirtualKeyCode;
        [FieldOffset(12)] public ushort wVirtualScanCode;
        [FieldOffset(14)] public char UnicodeChar;
        [FieldOffset(16)] public uint dwControlKeyState;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool AttachConsole(uint dwProcessId);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetConsoleScreenBufferInfo(IntPtr hConsoleOutput, out CONSOLE_SCREEN_BUFFER_INFO info);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool ReadConsoleOutputCharacterW(IntPtr hConsoleOutput, StringBuilder lpCharacter, uint nLength, COORD dwReadCoord, out uint lpNumberOfCharsRead);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool WriteConsoleInputW(IntPtr hConsoleInput, INPUT_RECORD[] lpBuffer, uint nLength, out uint lpNumberOfEventsWritten);
    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr hObject);

    const uint GENERIC_READ = 0x80000000;
    const uint GENERIC_WRITE = 0x40000000;
    const uint FILE_SHARE_READ = 0x00000001;
    const uint FILE_SHARE_WRITE = 0x00000002;
    const uint OPEN_EXISTING = 3;
    const ushort KEY_EVENT = 1;

    static IntPtr OpenConsole(string name, uint access) {
        return CreateFileW(name, access, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
    }

    static bool Attach(uint pid) {
        FreeConsole();
        if (AttachConsole(pid)) return true;
        int err = Marshal.GetLastWin32Error();
        Console.Error.WriteLine("AttachConsole(" + pid + ") failed: error " + err);
        return false;
    }

    static string Snapshot(uint pid) {
        if (!Attach(pid)) return "";
        IntPtr conout = OpenConsole("CONOUT$", GENERIC_READ | GENERIC_WRITE);
        if (conout == new IntPtr(-1)) { Console.Error.WriteLine("CONOUT$ open failed"); return ""; }
        try {
            CONSOLE_SCREEN_BUFFER_INFO info;
            if (!GetConsoleScreenBufferInfo(conout, out info)) { Console.Error.WriteLine("GetConsoleScreenBufferInfo failed"); return ""; }
            int width = info.srWindow.Right - info.srWindow.Left + 1;
            int top = info.srWindow.Top;
            int bottom = info.srWindow.Bottom;
            if (width <= 0) width = info.dwSize.X;
            if (bottom < top) { top = 0; bottom = Math.Min((int)info.dwSize.Y, 60) - 1; }
            if (bottom - top > 200) top = bottom - 200;
            StringBuilder sb = new StringBuilder();
            for (int row = top; row <= bottom; row++) {
                StringBuilder line = new StringBuilder(width);
                COORD coord; coord.X = 0; coord.Y = (short)row;
                uint read;
                if (!ReadConsoleOutputCharacterW(conout, line, (uint)width, coord, out read)) continue;
                string text = line.ToString().TrimEnd(' ', '\0', '?');
                sb.AppendLine(text);
            }
            return sb.ToString();
        } finally {
            CloseHandle(conout);
            FreeConsole();
        }
    }

    static ushort VirtualKeyFor(char c) {
        if (c == '\r') return 0x0D;
        if (c == '\t') return 0x09;
        if (c == '\b') return 0x08;
        if (c == 0x1B) return 0x1B;
        if (c == ' ') return 0x20;
        if (c >= 'a' && c <= 'z') return (ushort)Char.ToUpperInvariant(c);
        if (c >= 'A' && c <= 'Z') return (ushort)c;
        if (c >= '0' && c <= '9') return (ushort)c;
        return 0;
    }

    static int Send(uint pid, string text, bool enter) {
        if (!Attach(pid)) return 1;
        IntPtr conin = OpenConsole("CONIN$", GENERIC_READ | GENERIC_WRITE);
        if (conin == new IntPtr(-1)) { Console.Error.WriteLine("CONIN$ open failed"); FreeConsole(); return 1; }
        try {
            if (enter) text = text + "\r";
            List<INPUT_RECORD> records = new List<INPUT_RECORD>();
            foreach (char ch in text) {
                ushort vk = VirtualKeyFor(ch);
                INPUT_RECORD down = new INPUT_RECORD();
                down.EventType = KEY_EVENT;
                down.bKeyDown = 1;
                down.wRepeatCount = 1;
                down.wVirtualKeyCode = vk;
                down.wVirtualScanCode = 0;
                down.UnicodeChar = ch;
                down.dwControlKeyState = 0;
                records.Add(down);
                INPUT_RECORD up = down;
                up.bKeyDown = 0;
                records.Add(up);
            }
            if (records.Count == 0) return 0;
            INPUT_RECORD[] arr = records.ToArray();
            uint written;
            if (!WriteConsoleInputW(conin, arr, (uint)arr.Length, out written)) {
                Console.Error.WriteLine("WriteConsoleInputW failed: error " + Marshal.GetLastWin32Error());
                return 1;
            }
            return 0;
        } finally {
            CloseHandle(conin);
            FreeConsole();
        }
    }

    public static int Main(string[] args) {
        if (args.Length < 1) {
            Console.Error.WriteLine("usage: ConsoleAttach.exe snapshot --pid <pid> | send --pid <pid> --text <text>");
            return 2;
        }
        string mode = args[0];
        uint pid = 0;
        string text = "";
        bool enter = false;
        for (int i = 1; i < args.Length; i++) {
            if (args[i] == "--pid" && i + 1 < args.Length) { uint.TryParse(args[++i], out pid); }
            else if (args[i] == "--text" && i + 1 < args.Length) { text = args[++i]; }
            else if (args[i] == "--enter") { enter = true; }
        }
        if (pid == 0) { Console.Error.WriteLine("--pid is required"); return 2; }
        if (mode == "snapshot") { Console.Out.Write(Snapshot(pid)); return 0; }
        if (mode == "send") { return Send(pid, text, enter); }
        Console.Error.WriteLine("unknown mode " + mode);
        return 2;
    }
}
