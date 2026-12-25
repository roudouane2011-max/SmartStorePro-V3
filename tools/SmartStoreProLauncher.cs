using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Threading;
using System.Windows.Forms;

namespace SmartStoreProLauncher
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            
            // 1. Check if server is running on port 3003
            if (!IsPortOpen("127.0.0.1", 3003))
            {
                string bundledNode = Path.Combine(baseDir, "runtime", "node.exe");
                ProcessStartInfo psiServer = new ProcessStartInfo
                {
                    FileName = File.Exists(bundledNode) ? bundledNode : "node.exe",
                    Arguments = "server.js",
                    WorkingDirectory = baseDir,
                    WindowStyle = ProcessWindowStyle.Hidden,
                    CreateNoWindow = true,
                    UseShellExecute = false
                };

                try
                {
                    Process.Start(psiServer);
                }
                catch (Exception ex)
                {
                    MessageBox.Show("تعذر تشغيل الخادم. تأكد من وجود ملفات البرنامج كاملة.\n" + ex.Message,
                        "SMART STORE PRO", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }

                // Wait for port 3003 to be ready
                int attempts = 0;
                while (!IsPortOpen("127.0.0.1", 3003) && attempts < 35)
                {
                    Thread.Sleep(150);
                    attempts++;
                }
                if (!IsPortOpen("127.0.0.1", 3003))
                {
                    MessageBox.Show("لم يبدأ الخادم على المنفذ 3003. راجع ملفات البرنامج أو سجل التشغيل.",
                        "SMART STORE PRO", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
            }

            // 2. Open dedicated app window in App Mode
            string url = "http://localhost:3003";
            string chrome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe");
            if (!File.Exists(chrome))
            {
                chrome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe");
            }
            if (!File.Exists(chrome))
            {
                chrome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe");
            }

            string edge = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe");
            if (!File.Exists(edge))
            {
                edge = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe");
            }

            if (File.Exists(chrome))
            {
                Process.Start(new ProcessStartInfo(chrome, "--app=" + url) { UseShellExecute = true });
            }
            else if (File.Exists(edge))
            {
                Process.Start(new ProcessStartInfo(edge, "--app=" + url) { UseShellExecute = true });
            }
            else
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
        }

        static bool IsPortOpen(string host, int port)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    var result = client.BeginConnect(host, port, null, null);
                    bool success = result.AsyncWaitHandle.WaitOne(400);
                    if (!success) return false;
                    client.EndConnect(result);
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }
    }
}
