using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32;

internal static class MultiVisionSetup
{
    private const string Marker = ".multivision-cli-owner";
    private static readonly string Root = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        @"Programs\MultiVision CLI");

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message,
        UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);

    private static void NotifyShells()
    {
        UIntPtr ignored;
        SendMessageTimeout(new IntPtr(0xffff), 0x1a, UIntPtr.Zero, "Environment", 2, 2000, out ignored);
    }

    private static bool Exists(string path)
    {
        try { File.GetAttributes(path); return true; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    private static void RejectReparse(string path)
    {
        if (Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Refusing a redirected path: " + path);
    }

    private static string Hash(Stream stream)
    {
        using (var sha = SHA256.Create())
            return Convert.ToBase64String(sha.ComputeHash(stream));
    }

    private static bool SamePath(string value)
    {
        return string.Equals(value.Trim().Trim('"').TrimEnd('\\', '/'), Root,
            StringComparison.OrdinalIgnoreCase);
    }

    private static bool HasPath(string value)
    {
        foreach (string entry in value.Split(';'))
            if (SamePath(entry)) return true;
        return false;
    }

    private static void ChangePath(RegistryKey key, string value)
    {
        RegistryValueKind kind = key.GetValue("Path") == null
            ? RegistryValueKind.ExpandString : key.GetValueKind("Path");
        if (kind != RegistryValueKind.String && kind != RegistryValueKind.ExpandString)
            throw new IOException("The user PATH is not a string.");
        key.SetValue("Path", value, kind);
    }

    private static Dictionary<string, ZipArchiveEntry> Inventory(ZipArchive zip, string root)
    {
        var files = new Dictionary<string, ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
        foreach (ZipArchiveEntry entry in zip.Entries)
        {
            if (entry.FullName.EndsWith("/", StringComparison.Ordinal)) continue;
            string rel = entry.FullName.Replace('/', '\\');
            if (rel.IndexOfAny(new[] { ':', '\r', '\n' }) >= 0 || Path.IsPathRooted(rel)
                || String.IsNullOrEmpty(entry.Name))
                throw new IOException("Invalid installer file name.");
            foreach (string part in rel.Split('\\'))
                if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".") || part.EndsWith(" "))
                    throw new IOException("Invalid installer path.");
            string dest = Path.GetFullPath(Path.Combine(root, rel));
            if (!dest.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase))
                throw new IOException("Installer entry is outside the destination.");
            files.Add(dest, entry);
        }
        foreach (string name in new[] { "multivision.exe", @"runtime\node.exe", @"runtime\LICENSE", @"app\src\cli.cjs",
            @"app\release-build.json", @"app\src\team-recovery.cjs", @"app\src\reconcile-exited-worker.cjs" })
            if (!files.ContainsKey(Path.Combine(root, name))) throw new IOException("Installer payload is incomplete.");
        return files;
    }

    private const string Manifest = ".multivision-install-files";
    private const string HerdrManifest = ".multivision-herdr-files";

    private static Dictionary<string, string> ExpectedHashes(Dictionary<string, ZipArchiveEntry> files)
    {
        var hashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var entry in files)
            using (Stream stream = entry.Value.Open()) hashes.Add(entry.Key, Hash(stream));
        return hashes;
    }

    private static bool Digest(string value)
    {
        return System.Text.RegularExpressions.Regex.IsMatch(value, @"\A[A-Za-z0-9+/]{43}=\z");
    }

    private static string MakeManifest(string root, Dictionary<string, string> hashes)
    {
        var rows = new List<string>();
        foreach (var entry in hashes) rows.Add(entry.Value + " " + entry.Key.Substring(root.Length + 1));
        return String.Join("\n", rows);
    }

    private static Dictionary<string, string> ReadManifest(string root, string receipt, string digest)
    {
        RejectReparse(receipt);
        var info = new FileInfo(receipt);
        if (!info.Exists || info.Length == 0 || info.Length > 262144)
            throw new IOException("The installation receipt is missing or invalid.");
        string document;
        using (Stream stream = File.OpenRead(receipt))
        {
            if (digest != null && Hash(stream) != digest) throw new IOException("The installation receipt changed.");
            stream.Position = 0;
            using (var reader = new StreamReader(stream)) document = reader.ReadToEnd();
        }
        var files = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string line in document.Split('\n'))
        {
            if (line.Length < 46 || line[44] != ' ' || !Digest(line.Substring(0, 44)))
                throw new IOException("Invalid installation receipt entry.");
            string rel = line.Substring(45).Replace('/', '\\');
            if (!System.Text.RegularExpressions.Regex.IsMatch(rel, @"\A[A-Za-z0-9_ .\\-]+\z") || Path.IsPathRooted(rel))
                throw new IOException("Invalid installation receipt path.");
            foreach (string part in rel.Split('\\'))
                if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") ||
                    System.Text.RegularExpressions.Regex.IsMatch(part, @"\A(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\.|\z)", System.Text.RegularExpressions.RegexOptions.IgnoreCase))
                    throw new IOException("Invalid installation receipt path.");
            string absolute = Path.GetFullPath(Path.Combine(root, rel));
            if (!absolute.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase) ||
                String.Equals(absolute, receipt, StringComparison.OrdinalIgnoreCase) ||
                String.Equals(absolute, Path.Combine(root, Marker), StringComparison.OrdinalIgnoreCase))
                throw new IOException("Invalid installation receipt destination.");
            files.Add(absolute, line.Substring(0, 44));
        }
        return files;
    }

    private static bool MatchesDirectory(string entry, string directory)
    {
        return String.Equals(Environment.ExpandEnvironmentVariables(entry.Trim().Trim('"')).TrimEnd('\\', '/'),
            directory, StringComparison.OrdinalIgnoreCase);
    }

    private static void RemoveHerdr(RegistryKey key, bool request, bool prompt)
    {
        string root = Path.Combine(Path.GetDirectoryName(Root), "MultiVision Herdr");
        string receipt = Path.Combine(root, HerdrManifest);
        if (!request && !prompt) return;
        if (!File.Exists(receipt))
        {
            if (Directory.Exists(root) || request)
                Console.WriteLine("Herdr was kept. This install does not have a MultiVision ownership receipt.");
            return;
        }
        if (!request)
        {
            Console.Write("Also remove the Herdr package installed by MultiVision? Herdr settings and sessions are kept. [y/N] ");
            string answer = Console.ReadLine();
            if (!String.Equals(answer == null ? "" : answer.Trim(), "y", StringComparison.OrdinalIgnoreCase) &&
                !String.Equals(answer == null ? "" : answer.Trim(), "yes", StringComparison.OrdinalIgnoreCase))
                return;
        }
        try
        {
            RejectReparse(root);
            var files = ReadManifest(root, receipt, null);
            if (!files.ContainsKey(Path.Combine(root, "herdr.exe"))) throw new IOException("Herdr receipt is incomplete.");
            foreach (Process process in Process.GetProcessesByName("herdr"))
                using (process)
                {
                    string image = process.MainModule.FileName;
                    if (image.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase))
                        throw new IOException("Herdr is running. Close its windows and server before removing the package.");
                }
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            CheckInstalled(root, files, seen, receipt, null);
            if (seen.Count != files.Count) throw new IOException("The installed Herdr package has missing files.");
            object raw = key.GetValue("Path", "", RegistryValueOptions.DoNotExpandEnvironmentNames);
            if (!(raw is string)) throw new IOException("The user PATH is not a string.");
            var entries = new List<string>(((string)raw).Split(';'));
            foreach (string file in seen) File.Delete(file);
            File.Delete(receipt);
            RemoveEmptyDirectories(root);
            if (entries.RemoveAll(entry => MatchesDirectory(entry, root)) != 0) ChangePath(key, String.Join(";", entries));
            NotifyShells();
            Console.WriteLine("Removed the MultiVision-installed Herdr package. Herdr settings and sessions were kept.");
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Could not finish removing Herdr: " + error.Message);
        }
    }
    private static void CheckInstalled(string dir, Dictionary<string, string> files, HashSet<string> seen, string metadata, string owner)
    {
        foreach (string entry in Directory.EnumerateFileSystemEntries(dir))
        {
            RejectReparse(entry);
            if (Directory.Exists(entry))
            {
                bool owned = false;
                foreach (string file in files.Keys)
                    if (file.StartsWith(entry + "\\", StringComparison.OrdinalIgnoreCase)) { owned = true; break; }
                if (!owned) throw new IOException("Setup stopped to preserve an unrecognized directory: " + entry);
                CheckInstalled(entry, files, seen, metadata, owner);
                continue;
            }
            if (String.Equals(entry, metadata, StringComparison.OrdinalIgnoreCase) ||
                String.Equals(entry, owner, StringComparison.OrdinalIgnoreCase)) continue;
            string expected;
            if (!files.TryGetValue(entry, out expected))
                throw new IOException("Setup stopped to preserve an unrecognized file: " + entry);
            using (Stream actual = File.Open(entry, FileMode.Open, FileAccess.Read, FileShare.None))
                if (Hash(actual) != expected)
                    throw new IOException("Setup stopped to preserve a changed file: " + entry);
            seen.Add(entry);
        }
    }

    private static void RemoveEmptyDirectories(string dir)
    {
        foreach (string child in Directory.GetDirectories(dir))
        {
            RejectReparse(child);
            RemoveEmptyDirectories(child);
        }
        Directory.Delete(dir); // Never recursively delete unverified files.
    }

    private static void EnsureNoConflictingLauncher()
    {
        foreach (string item in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            string folder = Environment.ExpandEnvironmentVariables(item.Trim().Trim('"'));
            if (!Path.IsPathRooted(folder) || SamePath(folder)) continue;
            foreach (string name in new[] { "multivision.exe", "multivision.cmd", "multivision.bat", "multivision.ps1" })
                if (File.Exists(Path.Combine(folder, name)))
                    throw new IOException("Another MultiVision launcher is already on PATH: " + Path.Combine(folder, name)
                        + ". Remove that install or its PATH entry before installing this one.");
        }
    }

    private static Dictionary<string, string> Stage(ZipArchive zip, string stage, string digest)
    {
        var files = Inventory(zip, stage);
        if (Exists(stage)) throw new IOException("The setup staging path already exists.");
        Directory.CreateDirectory(stage);
        var written = new List<string>();
        try
        {
            foreach (var entry in files)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(entry.Key));
                using (Stream file = File.Open(entry.Key, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    written.Add(entry.Key);
                    using (Stream source = entry.Value.Open()) source.CopyTo(file);
                }
            }
            string marker = Path.Combine(stage, Marker);
            string receipt = Path.Combine(stage, Manifest);
            var hashes = ExpectedHashes(files);
            File.WriteAllText(receipt, MakeManifest(stage, hashes));
            written.Add(receipt);
            using (Stream manifest = File.OpenRead(receipt))
                File.WriteAllText(marker, digest + "\n" + Hash(manifest));
            written.Add(marker);
            VerifyComplete(stage, hashes);
            return hashes;
        }
        catch
        {
            foreach (string file in written) File.Delete(file);
            RemoveEmptyDirectories(stage);
            throw;
        }
    }

    private static void Install(ZipArchive zip, RegistryKey key, string oldPath, string digest)
    {
        if (Exists(Root) || HasPath(oldPath))
            throw new IOException("MultiVision is already installed. Use MultiVision-Setup.exe update.");
        EnsureNoConflictingLauncher();
        string stage = Root + ".setup-" + Guid.NewGuid().ToString("N");
        var hashes = Stage(zip, stage, digest);
        bool moved = false;
        try
        {
            Directory.Move(stage, Root);
            moved = true;
            ChangePath(key, oldPath + (oldPath.Length == 0 ? "" : ";") + Root);
        }
        catch
        {
            RemoveVerified(moved ? Root : stage, Rebase(stage, moved ? Root : stage, hashes));
            throw;
        }
        NotifyShells();
        Console.WriteLine("Installed MultiVision for this Windows user. Open a new terminal and run multivision --version.");
    }

    private static Dictionary<string, string> Rebase(string from, string to, Dictionary<string, string> hashes)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in hashes) result.Add(to + item.Key.Substring(from.Length), item.Value);
        return result;
    }

    private static HashSet<string> VerifyComplete(string dir, Dictionary<string, string> hashes)
    {
        RejectReparse(dir);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string receipt = Path.Combine(dir, Manifest), marker = Path.Combine(dir, Marker);
        RejectReparse(receipt);
        RejectReparse(marker);
        if (!File.Exists(receipt) || !File.Exists(marker)) throw new IOException("The installation receipt is missing.");
        CheckInstalled(dir, hashes, seen, receipt, marker);
        if (seen.Count != hashes.Count) throw new IOException("The installed MultiVision package has missing files.");
        return seen;
    }

    private static void RemoveVerified(string dir, Dictionary<string, string> hashes)
    {
        var seen = VerifyComplete(dir, hashes);
        foreach (string file in seen) File.Delete(file);
        File.Delete(Path.Combine(dir, Manifest));
        File.Delete(Path.Combine(dir, Marker));
        RemoveEmptyDirectories(dir);
    }

    private static void EnsureCliClosed()
    {
        foreach (string name in new[] { "multivision", "node" })
            foreach (Process process in Process.GetProcessesByName(name))
                using (process)
                {
                    string image;
                    try { image = process.MainModule.FileName; }
                    catch (InvalidOperationException) { if (process.HasExited) continue; throw; }
                    catch (System.ComponentModel.Win32Exception)
                    {
                        if (process.HasExited) continue;
                        throw new IOException("Setup could not verify that all MultiVision processes are closed. Close MultiVision and retry from a regular terminal.");
                    }
                    if (image.StartsWith(Root + "\\", StringComparison.OrdinalIgnoreCase))
                        throw new IOException("MultiVision is open. Stop the dashboard and close its other terminals, then run update again.");
                }
    }

    private static void Update(ZipArchive zip, string digest)
    {
        if (!Directory.Exists(Root)) throw new IOException("MultiVision is not installed. Use MultiVision-Setup.exe install.");
        EnsureCliClosed();
        string marker = Path.Combine(Root, Marker);
        RejectReparse(marker);
        var info = new FileInfo(marker);
        if (!info.Exists || info.Length > 150) throw new IOException("MultiVision ownership receipt is missing or invalid.");
        var record = File.ReadAllText(marker).Split('\n');
        if (record.Length != 3 || !Digest(record[0]) || !Digest(record[2]) ||
            !System.Text.RegularExpressions.Regex.IsMatch(record[1], @"\A[a-f0-9]{10}\z"))
            throw new IOException("This legacy installation needs its original setup once. Receipt-backed installations can update in place.");
        var previous = ReadManifest(Root, Path.Combine(Root, Manifest), record[2]);
        foreach (string name in new[] { "multivision.exe", @"runtime\node.exe", @"app\src\cli.cjs" })
            if (!previous.ContainsKey(Path.Combine(Root, name))) throw new IOException("MultiVision receipt is incomplete.");
        VerifyComplete(Root, previous);
        string nextId = digest.Split('\n')[1];
        if (String.Join("\n", record[0], record[1]) == digest)
        {
            Console.WriteLine("MultiVision is already on setup " + nextId + ".");
            return;
        }

        string stage = Root + ".setup-" + Guid.NewGuid().ToString("N");
        string backup = Root + ".previous-" + Guid.NewGuid().ToString("N");
        var candidate = Stage(zip, stage, digest);
        bool installed = false;
        try
        {
            EnsureCliClosed();
            VerifyComplete(Root, previous);
            Directory.Move(Root, backup);
            try
            {
                Directory.Move(stage, Root);
                installed = true;
            }
            catch
            {
                try { Directory.Move(backup, Root); }
                catch { throw new IOException("Update interrupted. The old install is preserved at: " + backup); }
                throw;
            }
        }
        finally
        {
            if (!installed)
                try { RemoveVerified(stage, candidate); }
                catch { Console.Error.WriteLine("Staged files were kept at: " + stage); }
        }
        try { RemoveVerified(backup, Rebase(Root, backup, previous)); }
        catch { Console.Error.WriteLine("Updated, but the previous files could not be removed safely: " + backup); }
        Console.WriteLine("Updated MultiVision from setup " + record[1] + " to " + nextId +
            ". Herdr, project data, integrations and PATH were not changed.");
    }

    private static void Uninstall(ZipArchive zip, RegistryKey key, string oldPath, string digest, bool removeHerdr, bool promptHerdr)
    {
        if (!Directory.Exists(Root)) throw new IOException("MultiVision CLI is not installed here.");
        string marker = Path.Combine(Root, Marker);
        RejectReparse(marker);
        if (!File.Exists(marker) || new FileInfo(marker).Length > 150) throw new IOException("MultiVision ownership receipt is missing or invalid.");
        var record = File.ReadAllText(marker).Split('\n');
        string receipt = null;
        Dictionary<string, string> files;
        if (record.Length == 3 && Digest(record[0]) && Digest(record[2]) &&
            System.Text.RegularExpressions.Regex.IsMatch(record[1], @"\A[a-f0-9]{10}\z"))
        {
            receipt = Path.Combine(Root, Manifest);
            files = ReadManifest(Root, receipt, record[2]);
            foreach (string required in new[] { "multivision.exe", @"runtime\node.exe", @"app\src\cli.cjs" })
                if (!files.ContainsKey(Path.Combine(Root, required))) throw new IOException("MultiVision receipt is incomplete.");
        }
        else if (String.Join("\n", record) == digest)
            files = ExpectedHashes(Inventory(zip, Root));
        else throw new IOException("This legacy installation needs its original setup once. New builds use MultiVision-Setup.exe.");
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        CheckInstalled(Root, files, seen, receipt, marker);
        var entries = new List<string>(oldPath.Split(';'));
        if (entries.RemoveAll(SamePath) != 0) ChangePath(key, String.Join(";", entries));
        foreach (string file in seen) File.Delete(file);
        if (receipt != null) File.Delete(receipt);
        File.Delete(marker);
        RemoveEmptyDirectories(Root);
        NotifyShells();
        Console.WriteLine("Uninstalled MultiVision CLI. User data and integrations were not removed.");
        RemoveHerdr(key, removeHerdr, promptHerdr);
    }

    public static int Main(string[] args)
    {
        bool skipWizard = args.Length == 2 && args[0] == "install" && args[1] == "--no-wizard";
        bool removeHerdr = args.Length == 2 && args[0] == "uninstall" && args[1] == "--remove-herdr";
        bool keepHerdr = args.Length == 2 && args[0] == "uninstall" && args[1] == "--keep-herdr";
        if (!skipWizard && !removeHerdr && !keepHerdr && (args.Length != 1 || (args[0] != "install" && args[0] != "update" && args[0] != "uninstall")))
        {
            Console.WriteLine("Usage: MultiVision-Setup.exe install [--no-wizard] | update | uninstall [--remove-herdr | --keep-herdr]");
            return args.Length == 0 || (args.Length == 1 && args[0] == "--help") ? 0 : 1;
        }
        try
        {
            if (!Path.IsPathRooted(Root)) throw new IOException("LocalAppData is not available.");
            foreach (string dir in new[] { Path.GetDirectoryName(Path.GetDirectoryName(Root)),
                Path.GetDirectoryName(Root), Root }) RejectReparse(dir);
            using (var mutex = new System.Threading.Mutex(false, @"Local\MultiVisionCliSetup"))
            {
                try { if (!mutex.WaitOne(0)) throw new IOException("Another MultiVision setup is running."); }
                catch (System.Threading.AbandonedMutexException) { }
                try
                {
                    using (RegistryKey key = Registry.CurrentUser.OpenSubKey("Environment", true))
                    using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                    {
                        if (key == null || payload == null) throw new IOException("User environment or installer payload is unavailable.");
                        object raw = key.GetValue("Path", "", RegistryValueOptions.DoNotExpandEnvironmentNames);
                        if (!(raw is string)) throw new IOException("The user PATH is not a string.");
                        // Match the filename suffix built from the complete setup executable.
                        string setupId;
                        using (Stream self = File.OpenRead(Assembly.GetExecutingAssembly().Location))
                        using (var sha = SHA256.Create())
                            setupId = BitConverter.ToString(sha.ComputeHash(self)).Replace("-", "").Substring(0, 10).ToLowerInvariant();
                        string digest = Hash(payload) + "\n" + setupId;
                        payload.Position = 0;
                        using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
                            if (args[0] == "install") Install(zip, key, (string)raw, digest);
                            else if (args[0] == "update") Update(zip, digest);
                            else Uninstall(zip, key, (string)raw, digest, removeHerdr,
                                !keepHerdr && !Console.IsInputRedirected && !Console.IsOutputRedirected);
                    }
                }
                finally { mutex.ReleaseMutex(); }
            }
            if (args[0] == "install" && !skipWizard &&
                !Console.IsInputRedirected && !Console.IsOutputRedirected)
            {
                Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) { e.Cancel = true; };
                try
                {
                    var start = new ProcessStartInfo(Path.Combine(Root,"multivision.exe"),"setup wizard");
                    start.UseShellExecute = false;
                    using (var child = Process.Start(start))
                    {
                        child.WaitForExit();
                        if (child.ExitCode != 0)
                            Console.Error.WriteLine("MultiVision is installed. To retry guided setup, run multivision setup wizard.");
                    }
                }
                catch (Exception)
                {
                    Console.Error.WriteLine("MultiVision is installed. Run multivision setup wizard in a new terminal.");
                }
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("MultiVision setup: " + error.Message);
            return 1;
        }
    }
}
