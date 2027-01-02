/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
namespace Listenarr.Application.Plugins.Contracts;

/// <summary>Only the declared scripts and styles from one validated startup package.</summary>
public sealed record PluginFrontend(
    InstalledPlugin Plugin,
    string? Frontend,
    IReadOnlyList<string> Styles,
    IReadOnlyDictionary<string, ReadOnlyMemory<byte>> Assets);
