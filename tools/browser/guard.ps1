# The Windows half of tools/browser/open.mjs: starts one test browser that can't outlive its test or fill the computer.
# The browser and all its processes are in a job object: Windows itself caps their memory together, and ends them all
# when this process ends, however it ends. This process ends when its standard input does, so when the test is gone.
# One JSON line per event: {"free": MB} (memory Windows can still give out), {"pid"}, {"mb", "each"} once a second, {"stop": why}, {"closed"}.
param([string]$Exe, [string]$Name, [int]$Port, [int]$MaxMB, [int]$FreeMB)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @'
using System; using System.IO; using System.Text; using System.Threading; using System.Diagnostics; using System.Runtime.InteropServices;
public static class TkBrowser {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long PerProc, PerJob; public uint Flags; public UIntPtr Min, Max; public uint Active; public UIntPtr Affinity; public uint Prio, Sched; }
  [StructLayout(LayoutKind.Sequential)] struct Ext { public Basic B; public ulong a, b, c, d, e, f; public UIntPtr ProcMem, JobMem, PeakProc, PeakJob; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Start { public int cb; public string r, d, t; public int x, y, w, h, cx, cy, fill, flags; public short show, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] struct Proc { public IntPtr p, t; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct Mem { public uint len, load; public ulong phys, freePhys, page, freePage, virt, freeVirt, ext; }
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int c, ref Ext i, int n);
  [DllImport("kernel32")] static extern bool QueryInformationJobObject(IntPtr j, int c, IntPtr i, int n, IntPtr r);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr j, uint c);
  [DllImport("kernel32")] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr p, uint c);
  [DllImport("kernel32")] static extern bool GlobalMemoryStatusEx(ref Mem m);
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string a, StringBuilder c, IntPtr p, IntPtr t, bool h, uint f, IntPtr e, string d, ref Start s, out Proc o);
  static void Say(string s) { try { Console.Out.WriteLine(s); Console.Out.Flush(); } catch { } }
  static long Free() { var m = new Mem(); m.len = (uint)Marshal.SizeOf(m); GlobalMemoryStatusEx(ref m); return (long)(m.freePage >> 20); }
  static long Peak(IntPtr job) {  // the most they used together, also between two looks
    int n = Marshal.SizeOf(typeof(Ext)); IntPtr b = Marshal.AllocHGlobal(n);
    try { return QueryInformationJobObject(job, 9, b, n, IntPtr.Zero) ? (long)((ulong)((Ext)Marshal.PtrToStructure(b, typeof(Ext))).PeakJob >> 20) : 0; } finally { Marshal.FreeHGlobal(b); }
  }
  static int[] Pids(IntPtr job) {
    int n = 8 + 8 * 2000; IntPtr b = Marshal.AllocHGlobal(n);
    try { if (!QueryInformationJobObject(job, 3, b, n, IntPtr.Zero)) return new int[0]; var r = new int[Marshal.ReadInt32(b, 4)]; for (int i = 0; i < r.Length; i++) r[i] = (int)Marshal.ReadInt64(b, 8 + 8 * i); return r; } finally { Marshal.FreeHGlobal(b); }
  }
  static void Clean(string prefix) {  // only while the line's place is ours: every such folder is a leftover or our own
    for (int i = 0; i < 20; i++) { bool left = false; foreach (var d in Directory.GetDirectories(Path.GetTempPath(), prefix + "*")) try { Directory.Delete(d, true); } catch { left = true; } if (!left) return; Thread.Sleep(100); }
  }
  public static int Run(string exe, string name, int port, int max, int need) {
    // The one before us may still be on its way out (its owner was killed, so its place was free at once).
    var one = new Mutex(false, "team-kit-test-browser");
    try { if (!one.WaitOne(15000)) { Say("{\"stop\":\"another test browser is still open on this computer after 15 s\"}"); return 4; } } catch (AbandonedMutexException) { }
    long free = Free(); Say("{\"free\":" + free + "}");
    if (free < need) { Say("{\"stop\":\"memory: Windows can give out only " + free + " MB more, a test browser starts from " + need + " MB\"}"); return 3; }
    Clean(name);
    string prof = Path.Combine(Path.GetTempPath(), name + Process.GetCurrentProcess().Id);
    IntPtr job = CreateJobObject(IntPtr.Zero, null); var e = new Ext(); e.B.Flags = 0x2000 | 0x200; e.JobMem = (UIntPtr)((ulong)(max + max / 2) << 20);  // ends with the job; the memory of all together: a wall for a sudden burst, above max, so that the reason below comes first
    if (!SetInformationJobObject(job, 9, ref e, Marshal.SizeOf(e))) { Say("{\"stop\":\"no job object: " + Marshal.GetLastWin32Error() + "\"}"); return 4; }
    var s = new Start(); s.cb = Marshal.SizeOf(s); Proc p;
    var cmd = new StringBuilder("\"" + exe + "\" --headless --disable-gpu --no-first-run --hide-scrollbars --remote-debugging-port=" + port + " \"--user-data-dir=" + prof + "\" about:blank");
    if (!CreateProcess(exe, cmd, IntPtr.Zero, IntPtr.Zero, false, 0x4 | 0x08000000, IntPtr.Zero, "C:\\", ref s, out p)) { Say("{\"stop\":\"the browser did not start: " + Marshal.GetLastWin32Error() + "\"}"); return 4; }
    if (!AssignProcessToJobObject(job, p.p)) { TerminateProcess(p.p, 1); Say("{\"stop\":\"the browser could not be put under a memory limit: " + Marshal.GetLastWin32Error() + "\"}"); return 4; }
    ResumeThread(p.t); Say("{\"pid\":" + p.pid + "}");
    var gone = new ManualResetEvent(false);
    var t = new Thread(() => { try { while (Console.In.ReadLine() != null) { } } catch { } gone.Set(); }); t.IsBackground = true; t.Start();
    int code = 0;
    for (int k = 1; !gone.WaitOne(100); k++) {
      var ids = Pids(job); if (ids.Length == 0) { Say("{\"stop\":\"the browser ended by itself\"}"); code = 5; break; }
      long sum = 0; var each = new StringBuilder();
      foreach (var id in ids) try { using (var q = Process.GetProcessById(id)) { long m = q.PrivateMemorySize64 >> 20; sum += m; each.Append(each.Length > 0 ? "," : "").Append("\"" + id + "\":" + m); } } catch { }
      long peak = Peak(job); if (peak > max) sum = Math.Max(sum, peak);
      if (sum > max || k % 10 == 0) Say("{\"mb\":" + sum + ",\"free\":" + Free() + ",\"each\":{" + each + "}}");
      if (sum > max) { Say("{\"stop\":\"memory: the browser used " + sum + " MB, the limit is " + max + " MB\"}"); code = 6; break; }
    }
    TerminateJobObject(job, 1);
    for (int i = 0; i < 50 && Pids(job).Length > 0; i++) Thread.Sleep(50);
    Clean(name); one.ReleaseMutex(); Say("{\"closed\":true}"); return code;
  }
}
'@
exit [TkBrowser]::Run($Exe, $Name, $Port, $MaxMB, $FreeMB)
