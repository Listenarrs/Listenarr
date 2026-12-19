namespace Listenarr.Infrastructure.FileSystem;

public sealed class LocalFileSystem : IFileSystem
{
    public string CurrentDirectory => Directory.GetCurrentDirectory();

    public bool FileExists(string path) => File.Exists(path);

    public bool DirectoryExists(string path) => Directory.Exists(path);

    public string? GetParentDirectory(string path) => Directory.GetParent(path)?.FullName;

    public DateTime GetLastWriteTimeUtc(string path) => File.GetLastWriteTimeUtc(path);

    public long GetFileLength(string path) => new FileInfo(path).Length;

    public bool IsReparsePoint(string path)
    {
        try
        {
            var attributes = File.GetAttributes(path);
            if (attributes.HasFlag(FileAttributes.ReparsePoint))
            {
                return true;
            }

            FileSystemInfo entry = attributes.HasFlag(FileAttributes.Directory)
                ? new DirectoryInfo(path)
                : new FileInfo(path);
            return entry.LinkTarget != null;
        }
        catch (FileNotFoundException)
        {
            return false;
        }
        catch (DirectoryNotFoundException)
        {
            return false;
        }
    }

    public string ReadAllText(string path) => File.ReadAllText(path);

    public byte[] ReadAllBytes(string path) => File.ReadAllBytes(path);

    public Stream OpenSharedRead(string path) => new FileStream(path, FileMode.Open, FileAccess.Read,
        FileShare.ReadWrite | FileShare.Delete, 64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);

    public Stream CreateTemporaryStream()
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.ReadWrite,
            Share = FileShare.None,
            BufferSize = 64 * 1024,
            Options = FileOptions.Asynchronous | FileOptions.DeleteOnClose
        };
        if (!OperatingSystem.IsWindows())
            options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        return new FileStream(Path.Join(Path.GetTempPath(), Path.GetRandomFileName()), options);
    }

    public void WriteAllText(string path, string contents) => File.WriteAllText(path, contents);

    public void DeleteFile(string path) => File.Delete(path);

    public void CreateDirectory(string path) => Directory.CreateDirectory(path);

    public void DeleteDirectory(string path, bool recursive) => Directory.Delete(path, recursive);

    public IEnumerable<string> EnumerateFiles(string path) => Directory.EnumerateFiles(path);

    public IEnumerable<string> EnumerateFiles(string path, string searchPattern, SearchOption searchOption) =>
        Directory.EnumerateFiles(path, searchPattern, searchOption);

    public IEnumerable<string> EnumerateDirectories(string path) =>
        Directory.EnumerateDirectories(path);

    public IEnumerable<string> EnumerateFileSystemEntries(string path) =>
        Directory.EnumerateFileSystemEntries(path);

    public IEnumerable<FileSystemEntrySnapshot> EnumerateEntries(string path)
    {
        var directory = new DirectoryInfo(path);
        foreach (var entry in directory.EnumerateFileSystemInfos())
        {
            yield return new FileSystemEntrySnapshot(
                entry.Name,
                entry.FullName,
                entry is DirectoryInfo,
                entry.LastWriteTime,
                entry.Attributes.HasFlag(FileAttributes.Hidden),
                entry.Attributes.HasFlag(FileAttributes.System));
        }
    }

    public IEnumerable<FileSystemRootSnapshot> EnumerateRoots()
    {
        if (OperatingSystem.IsWindows())
        {
            foreach (var drive in DriveInfo.GetDrives().Where(drive => drive.IsReady))
            {
                yield return new FileSystemRootSnapshot(
                    $"{drive.Name} ({drive.VolumeLabel})",
                    drive.RootDirectory.FullName,
                    drive.RootDirectory.LastWriteTime);
            }

            yield break;
        }

        var root = new DirectoryInfo("/");
        yield return new FileSystemRootSnapshot(root.Name, root.FullName, root.LastWriteTime);
    }

    public string[] GetFiles(string path, string searchPattern, SearchOption searchOption) =>
        Directory.GetFiles(path, searchPattern, searchOption);

    public Task<bool> FilesHaveSameContentAsync(
        string firstPath,
        string secondPath,
        CancellationToken cancellationToken = default) =>
        FileSystemSafety.FilesHaveSameContentAsync(firstPath, secondPath, cancellationToken);

    public bool TryValidateMutationTarget(
        string targetPath,
        IEnumerable<string?> allowedRoots,
        out string normalizedPath,
        out string reason) =>
        FileSystemSafety.TryValidateMutationTarget(
            targetPath,
            allowedRoots,
            out normalizedPath,
            out reason);

    public void DeleteEmptyDirectories(string rootPath) =>
        FileSystemSafety.DeleteEmptyDirectories(rootPath);
}
