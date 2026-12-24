using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Listenarr.Infrastructure.FileSystem;

internal sealed partial class PinnedDirectoryCreation
{
    private const int FcntlGetStatusFlags = 3;
    private const int FcntlSetStatusFlags = 4;

    private static void CreateRelativeHardLinkWindows(
        SafeFileHandle sourceHandle,
        SafeFileHandle destinationDirectoryHandle,
        string destinationName)
    {
        var fileNameBytes = System.Text.Encoding.Unicode.GetBytes(destinationName);
        var rootDirectoryOffset = IntPtr.Size == 8 ? 8 : 4;
        var fileNameLengthOffset = rootDirectoryOffset + IntPtr.Size;
        var fileNameOffset = fileNameLengthOffset + sizeof(uint);
        var bufferSize = checked(fileNameOffset + fileNameBytes.Length);
        var buffer = Marshal.AllocHGlobal(bufferSize);
        try
        {
            for (var index = 0; index < bufferSize; index++)
            {
                Marshal.WriteByte(buffer, index, 0);
            }

            Marshal.WriteByte(buffer, 0, 0);
            Marshal.WriteIntPtr(
                buffer,
                rootDirectoryOffset,
                destinationDirectoryHandle.DangerousGetHandle());
            Marshal.WriteInt32(
                buffer,
                fileNameLengthOffset,
                fileNameBytes.Length);
            Marshal.Copy(
                fileNameBytes,
                0,
                buffer + fileNameOffset,
                fileNameBytes.Length);
            const int fileLinkInformation = 11;
            var status = NtSetInformationFile(
                sourceHandle,
                out _,
                buffer,
                checked((uint)bufferSize),
                fileLinkInformation);
            if (status < 0)
            {
                var error = unchecked((int)RtlNtStatusToDosError(status));
                throw new Win32Exception(
                    error,
                    $"Could not create a hardlink relative to the pinned destination directory (Windows error {error}).");
            }
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private static SafeFileHandle CreateRelativeReadWriteFileUnix(
        SafeFileHandle parentHandle,
        string fileName)
    {
        var fd = OpenAt(
            parentHandle.DangerousGetHandle().ToInt32(),
            fileName,
            UnixOpenFlags.CreateReadWriteExclusiveNoFollow(),
            UnixFileMode);
        if (fd >= 0)
        {
            return new SafeFileHandle(new IntPtr(fd), ownsHandle: true);
        }

        throw new Win32Exception(
            Marshal.GetLastWin32Error(),
            "Could not create a pinned read-write file.");
    }

    private static SafeFileHandle OpenRelativeFileUnix(
        SafeFileHandle parentHandle,
        string fileName,
        string fullPath)
    {
        var fd = OpenAt(
            parentHandle.DangerousGetHandle().ToInt32(),
            fileName,
            UnixOpenFlags.OpenReadNoFollow(),
            mode: 0);
        if (fd >= 0)
        {
            var handle = new SafeFileHandle(new IntPtr(fd), ownsHandle: true);
            try
            {
                ClearNonBlockingOnRegularFile(handle);
                return handle;
            }
            catch
            {
                handle.Dispose();
                throw;
            }
        }

        throw new Win32Exception(
            Marshal.GetLastWin32Error(),
            $"Could not open pinned file '{fullPath}'.");
    }

    // O_NONBLOCK stops open() from blocking on a FIFO before the file type is known.
    // It has no effect on ordinary regular files. .NET 11 reads the real O_NONBLOCK
    // state to classify a handle as asynchronous, and a nonblocking handle takes a
    // read path that ignores the requested offset. Clear the flag on a regular file
    // so managed streams use ordinary positional reads.
    private static void ClearNonBlockingOnRegularFile(SafeFileHandle handle)
    {
        if (!HandleIsRegularFile(handle))
        {
            return;
        }

        var descriptor = handle.DangerousGetHandle().ToInt32();
        var statusFlags = Fcntl(descriptor, FcntlGetStatusFlags, IntPtr.Zero);
        if (statusFlags < 0)
        {
            throw new Win32Exception(
                Marshal.GetLastWin32Error(),
                "Could not read the pinned file status flags.");
        }

        var nonBlocking = UnixOpenFlags.NonBlockingFlag();
        if ((statusFlags & nonBlocking) == 0)
        {
            return;
        }

        if (Fcntl(
                descriptor,
                FcntlSetStatusFlags,
                new IntPtr(statusFlags & ~nonBlocking)) != 0)
        {
            throw new Win32Exception(
                Marshal.GetLastWin32Error(),
                "Could not clear nonblocking mode on the pinned file handle.");
        }
    }

    private static SafeFileHandle OpenRelativeFileForWriteUnix(
        SafeFileHandle parentHandle,
        string fileName,
        string fullPath,
        bool readable = false)
    {
        var fd = OpenAt(
            parentHandle.DangerousGetHandle().ToInt32(),
            fileName,
            readable
                ? UnixOpenFlags.OpenReadWriteNoFollow()
                : UnixOpenFlags.OpenWriteNoFollow(),
            mode: 0);
        if (fd >= 0)
        {
            return new SafeFileHandle(new IntPtr(fd), ownsHandle: true);
        }

        throw new Win32Exception(
            Marshal.GetLastWin32Error(),
            $"Could not open pinned file for writing '{fullPath}'.");
    }

    private static void EnsureFileHandleIsNotReparsePoint(
        SafeFileHandle handle,
        string path)
    {
        if (!GetFileAttributeTagInformationByHandleEx(
                handle,
                FileInformationClass.FileAttributeTagInfo,
                out var information,
                (uint)Marshal.SizeOf<FileAttributeTagInformation>()))
        {
            throw new Win32Exception(
                Marshal.GetLastWin32Error(),
                $"Could not inspect pinned file '{path}'.");
        }

        if ((information.FileAttributes & FileAttributeReparsePoint) != 0)
        {
            throw new InvalidOperationException(
                "A pinned file cannot be a symbolic link or reparse point.");
        }
    }
}
