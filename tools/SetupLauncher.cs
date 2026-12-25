using System;
using System.IO;
using System.Reflection;
using System.IO.Compression;
using System.Windows.Forms;

namespace SmartStoreProSetup
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }
    }

    internal sealed class SetupForm : Form
    {
        private readonly RadioButton serverOption = new RadioButton();
        private readonly RadioButton cashierOption = new RadioButton();
        private readonly Button installButton = new Button();
        private readonly ProgressBar progress = new ProgressBar();
        private readonly Label status = new Label();

        internal SetupForm()
        {
            Text = "إعداد SMART STORE PRO V3";
            Width = 590;
            Height = 330;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            RightToLeft = RightToLeft.Yes;
            RightToLeftLayout = true;

            var heading = new Label
            {
                Text = "اختر دور هذا الحاسوب",
                Left = 28,
                Top = 20,
                Width = 520,
                Height = 30,
                Font = new System.Drawing.Font("Segoe UI", 14, System.Drawing.FontStyle.Bold),
                TextAlign = System.Drawing.ContentAlignment.MiddleRight
            };
            serverOption.Text = "السيرفر — يضم التطبيق وRuntime وقاعدة البيانات المركزية";
            serverOption.SetBounds(36, 76, 510, 28);
            serverOption.Checked = true;
            cashierOption.Text = "الكاشير — يثبّت مشغّل الاتصال بالسيرفر فقط";
            cashierOption.SetBounds(36, 118, 510, 28);
            status.Text = "تثبيت السيرفر ينشئ قاعدة جديدة عند أول تثبيت ويحافظ على قاعدة موجودة عند التحديث.";
            status.SetBounds(36, 163, 510, 48);
            status.TextAlign = System.Drawing.ContentAlignment.MiddleRight;
            progress.SetBounds(36, 220, 510, 20);
            progress.Visible = false;
            installButton.Text = "تثبيت";
            installButton.SetBounds(36, 254, 145, 34);
            installButton.Click += InstallClicked;

            Controls.Add(heading);
            Controls.Add(serverOption);
            Controls.Add(cashierOption);
            Controls.Add(status);
            Controls.Add(progress);
            Controls.Add(installButton);
        }

        private void InstallClicked(object sender, EventArgs args)
        {
            if (!Environment.Is64BitOperatingSystem)
            {
                MessageBox.Show("هذه الحزمة تحتاج Windows بنواة 64-bit.", Text,
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            installButton.Enabled = false;
            progress.Visible = true;
            progress.Style = ProgressBarStyle.Marquee;
            status.Text = "جارٍ تثبيت الملفات...";
            try
            {
                string programs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "SmartStorePro-V3");
                if (serverOption.Checked)
                {
                    InstallServer(programs);
                    string cmd = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "cmd.exe");
                    string batch = Path.Combine(programs, "start_app.bat");
                    CreateShortcut("SmartStorePro Server.lnk", cmd, "/c \"\"" + batch + "\"\"", programs, Path.Combine(programs, "SmartStorePro.exe"));
                    MessageBox.Show("اكتمل تثبيت السيرفر. شغّل اختصار SmartStorePro Server، ثم أكمل الإعداد الأول لإنشاء حساب المدير.\nقاعدة البيانات المرفقة فارغة وجاهزة. إذا كانت هناك قاعدة سابقة في مجلد التثبيت فسيتم الحفاظ عليها.",
                        Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                else
                {
                    string clientDir = Path.Combine(programs, "Client");
                    Directory.CreateDirectory(clientDir);
                    ExtractClient(clientDir);
                    string script = Path.Combine(clientDir, "start_client.vbs");
                    string wscript = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "wscript.exe");
                    CreateShortcut("SmartStorePro Cashier.lnk", wscript, "\"" + script + "\"", clientDir, wscript);
                    MessageBox.Show("اكتمل تثبيت الكاشير. افتح اختصار SmartStorePro Cashier وأدخل عنوان IP أو اسم حاسوب السيرفر.",
                        Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                status.Text = "تم التثبيت بنجاح.";
                Close();
            }
            catch (Exception ex)
            {
                progress.Style = ProgressBarStyle.Blocks;
                progress.Visible = false;
                installButton.Enabled = true;
                status.Text = "تعذر إكمال التثبيت.";
                MessageBox.Show("تعذر تثبيت SmartStorePro. أغلق البرنامج إذا كان يعمل ثم أعد المحاولة.\n" + ex.Message,
                    Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private static void InstallServer(string destination)
        {
            Directory.CreateDirectory(destination);
            string dataDir = Path.Combine(destination, "data");
            string database = Path.Combine(dataDir, "smart_store.db");
            bool preserveDatabase = File.Exists(database);
            byte[] emptyDatabase = null;

            using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("SmartStorePayload.zip"))
            {
                if (payload == null) throw new InvalidOperationException("ملفات التثبيت المضمّنة غير موجودة.");
                using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string name = entry.FullName.Replace('\\', '/');
                        if (!name.StartsWith("server/", StringComparison.OrdinalIgnoreCase)) continue;
                        string relative = name.Substring("server/".Length);
                        if (relative == "templates/smart_store.db")
                        {
                            using (Stream source = entry.Open())
                            using (var memory = new MemoryStream())
                            {
                                source.CopyTo(memory);
                                emptyDatabase = memory.ToArray();
                            }
                            continue;
                        }
                        if (relative.StartsWith("data/", StringComparison.OrdinalIgnoreCase)) continue;

                        string target = SafeDestination(destination, relative);
                        if (name.EndsWith("/", StringComparison.Ordinal))
                        {
                            Directory.CreateDirectory(target);
                            continue;
                        }
                        Directory.CreateDirectory(Path.GetDirectoryName(target));
                        using (Stream source = entry.Open())
                        using (var output = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None))
                            source.CopyTo(output);
                    }
                }
            }

            if (emptyDatabase == null) throw new InvalidOperationException("قاعدة البيانات الجاهزة غير موجودة داخل الحزمة.");
            Directory.CreateDirectory(dataDir);
            if (!preserveDatabase) File.WriteAllBytes(database, emptyDatabase);
        }

        private static void ExtractClient(string destination)
        {
            using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("SmartStorePayload.zip"))
            {
                if (payload == null) throw new InvalidOperationException("ملفات التثبيت المضمّنة غير موجودة.");
                using (var archive = new ZipArchive(payload, ZipArchiveMode.Read))
                {
                    ZipArchiveEntry entry = null;
                    foreach (ZipArchiveEntry candidate in archive.Entries)
                    {
                        if (candidate.FullName.Replace('\\', '/') == "client/start_client.vbs")
                        {
                            entry = candidate;
                            break;
                        }
                    }
                    if (entry == null) throw new InvalidOperationException("مشغّل الكاشير غير موجود داخل الحزمة.");
                    string target = SafeDestination(destination, "start_client.vbs");
                    Directory.CreateDirectory(destination);
                    using (Stream source = entry.Open())
                    using (var output = new FileStream(target, FileMode.Create, FileAccess.Write, FileShare.None))
                        source.CopyTo(output);
                }
            }
        }

        private static string SafeDestination(string root, string relative)
        {
            string fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string fullPath = Path.GetFullPath(Path.Combine(fullRoot, relative.Replace('/', Path.DirectorySeparatorChar)));
            if (!fullPath.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("مسار ملف غير آمن داخل الحزمة.");
            return fullPath;
        }

        private static void CreateShortcut(string fileName, string target, string arguments, string workingDirectory, string icon)
        {
            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new InvalidOperationException("تعذر إنشاء اختصار سطح المكتب.");
            object shell = Activator.CreateInstance(shellType);
            object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell,
                new object[] { Path.Combine(desktop, fileName) });
            Type shortcutType = shortcut.GetType();
            shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { target });
            shortcutType.InvokeMember("Arguments", BindingFlags.SetProperty, null, shortcut, new object[] { arguments });
            shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDirectory });
            shortcutType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { icon + ",0" });
            shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
        }
    }
}
