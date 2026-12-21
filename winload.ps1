# The real disks and network cards of the Windows machine around a WSL Linux, for orgchart.py: Linux
# in WSL only sees a virtual disk and a virtual card. One process per computer, kept; each line on
# stdin asks for one sample. It uses two calls and nothing else: IOCTL_DISK_PERFORMANCE per physical
# disk and GetIfTable2 for the network cards. No performance counter library (its names are
# translated, and asking it for a graphics card can hang the driver), no WMI, no administrator rights.
#   disk <n> <idle, 100 ns> <clock, 100 ns> <bytes read> <bytes written>
#   net <n> <bytes in> <bytes out> <link speed, bit/s>
#   clock <ms>, then: end
# "busy" and out: another one is still alive on Windows (a name in the session, held by the process
# itself, so also one that Linux thinks it killed). It ends when stdin ends, and by itself when a
# sample takes over 8 s or nobody asked for 15 minutes.
$ErrorActionPreference = 'Stop'
$new = $false
$alone = New-Object System.Threading.Mutex($false, 'Local\team-kit-winload', [ref]$new)
if (-not $new) { [Console]::Out.WriteLine('busy'); [Console]::Out.WriteLine('end'); exit }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;
public static class TeamKitLoad {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sec, uint how, uint flags, IntPtr tpl);
  [DllImport("kernel32.dll")]
  static extern bool DeviceIoControl(SafeFileHandle h, uint code, IntPtr inp, int inLen, byte[] outp, int outLen, out int got, IntPtr ov);
  [DllImport("iphlpapi.dll")]
  static extern int GetIfTable2(out IntPtr table);
  [DllImport("iphlpapi.dll")]
  static extern void FreeMibTable(IntPtr table);
  static int began = 0, asked = Environment.TickCount;  // began: 0 = no sample under way
  static Timer watch;
  static void Look(object x) {
    int now = Environment.TickCount, b = began;
    if ((b != 0 && now - b > 8000) || now - asked > 900000) System.Diagnostics.Process.GetCurrentProcess().Kill();
  }
  public static void Watch() { watch = new Timer(Look, null, 2000, 2000); }
  public static string Sample() {
    asked = Environment.TickCount; began = asked == 0 ? 1 : asked;
    var s = new StringBuilder();
    for (int n = 0; n < 16; n++)  // opened with no access rights
      using (var h = CreateFileW(@"\\.\PhysicalDrive" + n, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
        var b = new byte[128]; int got;
        if (!h.IsInvalid && DeviceIoControl(h, 0x70020, IntPtr.Zero, 0, b, b.Length, out got, IntPtr.Zero))
          s.Append("disk " + n + " " + BitConverter.ToInt64(b, 32) + " " + BitConverter.ToInt64(b, 56) + " " + BitConverter.ToInt64(b, 0) + " " + BitConverter.ToInt64(b, 8) + "\n");
      }
    IntPtr t;
    if (GetIfTable2(out t) == 0) {
      int rows = Marshal.ReadInt32(t);
      for (int i = 0; i < rows; i++) {  // MIB_IF_ROW2, 1352 bytes; the interface's number is its id
        IntPtr r = IntPtr.Add(t, 8 + i * 1352);
        if ((Marshal.ReadByte(r, 1152) & 3) != 1 || Marshal.ReadInt32(r, 1156) != 1) continue;  // hardware, not a filter on it; up
        s.Append("net " + Marshal.ReadInt32(r, 8) + " " + Marshal.ReadInt64(r, 1208) + " " + Marshal.ReadInt64(r, 1280) + " " + Marshal.ReadInt64(r, 1192) + "\n");
      }
      FreeMibTable(t);
    }
    began = 0;
    return s.ToString();
  }
}
'@
[TeamKitLoad]::Watch()
$clock = [System.Diagnostics.Stopwatch]::StartNew()
while ($null -ne [Console]::In.ReadLine()) {
  [Console]::Out.Write([TeamKitLoad]::Sample())
  [Console]::Out.WriteLine("clock $($clock.ElapsedMilliseconds)")
  [Console]::Out.WriteLine('end')
  [Console]::Out.Flush()
}
