/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
namespace Listenarr.Infrastructure.Notifications.Discord;

internal static class DiscordBotOutputReader
{
    // Drain oversized lines without retaining them. Never treat a suffix of an
    // oversized line as an independent diagnostic event.
    internal static async Task ReadAsync(TextReader reader, Action<string?> onLine)
    {
        var buffer = new char[4096];
        var line = new char[DiscordBotDiagnosticProtocol.MaxLineLength];
        var length = 0;
        var oversized = false;
        var skipLf = false;

        void FinishLine()
        {
            onLine(oversized ? null : new string(line, 0, length));
            length = 0;
            oversized = false;
        }

        int count;
        while ((count = await reader.ReadAsync(buffer.AsMemory())) != 0)
        {
            for (var i = 0; i < count; i++)
            {
                var ch = buffer[i];
                if (skipLf)
                {
                    skipLf = false;
                    if (ch == '\n') continue;
                }

                if (ch is '\r' or '\n')
                {
                    FinishLine();
                    skipLf = ch == '\r';
                }
                else if (!oversized)
                {
                    if (length == line.Length) oversized = true;
                    else line[length++] = ch;
                }
            }
        }

        if (length != 0 || oversized) FinishLine();
    }
}
