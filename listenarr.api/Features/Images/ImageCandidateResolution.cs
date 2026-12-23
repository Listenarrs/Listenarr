/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */

namespace Listenarr.Api.Features.Images;

internal enum ImageResolutionSource
{
    Unknown,
    Book,
    Author
}

internal sealed record ImageCandidateResolution(
    string? RelativePath,
    ImageResolutionSource Source,
    bool SkippedKnownMissing = false,
    bool CanCacheMissing = false);
