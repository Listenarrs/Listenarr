/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.IO.Compression;
using System.Text.Json;

namespace Listenarr.Tests.Builders;

/// <summary>Local fixtures only. Any DLL bytes are for metadata inspection, never activation.</summary>
internal sealed class PluginPackageBuilder
{
    private string _id = "demo";
    private string _version = "1.0.0";
    private string? _frontend = "app.js";
    private string[] _styles = [];
    private byte[]? _backend;
    private readonly List<(string Name, string Content, int? Attributes)> _entries = [];

    public PluginPackageBuilder WithId(string id)
    {
        _id = id;
        return this;
    }

    public PluginPackageBuilder WithBackend(byte[] image)
    {
        _backend = image;
        return this;
    }

    public PluginPackageBuilder WithStyles(params string[] styles)
    {
        _styles = styles;
        return this;
    }

    public PluginPackageBuilder WithVersion(string version)
    {
        _version = version;
        return this;
    }

    public PluginPackageBuilder WithFrontend(string? frontend)
    {
        _frontend = frontend;
        return this;
    }

    public PluginPackageBuilder WithEntry(string name, string content = "fixture", int? attributes = null)
    {
        _entries.Add((name, content, attributes));
        return this;
    }

    public MemoryStream Build()
    {
        var output = new MemoryStream();
        using (var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
        {
            var manifest = JsonSerializer.Serialize(new { id = _id, version = _version, frontend = _frontend, styles = _styles });
            Write("plugin.json", manifest, null);
            if (_frontend is not null)
            {
                Write("ui/app.js", "/* inert */", null);
            }

            if (_backend is not null)
            {
                using var outputStream = archive.CreateEntry("fixture.dll", CompressionLevel.NoCompression).Open();
                outputStream.Write(_backend);
            }

            foreach (var (name, content, attributes) in _entries)
            {
                Write(name, content, attributes);
            }

            void Write(string name, string content, int? attributes)
            {
                var entry = archive.CreateEntry(name);
                if (attributes.HasValue)
                {
                    entry.ExternalAttributes = attributes.Value;
                }

                using var writer = new StreamWriter(entry.Open());
                writer.Write(content);
            }
        }

        output.Position = 0;
        return output;
    }
}
