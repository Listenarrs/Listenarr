/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
namespace Listenarr.Domain.Audiobooks;

public enum AuthorIdentityStatus
{
    Unresolved = 0,
    Resolved = 1,
    Conflict = 2,
    Merged = 3
}

public enum AuthorCreditOwnership
{
    Imported = 0,
    Provider = 1,
    Manual = 2
}

public enum AuthorIdentifierEvidence
{
    Unverified = 0,
    VerifiedProviderCredit = 1,
    ExplicitUserConfirmation = 2
}

/// <summary>
/// Durable library identity, independent of the provider metadata cache.
/// Persistence and reconciliation are introduced separately.
/// </summary>
public sealed class AuthorIdentity
{
    public int Id { get; set; }
    public string DisplayName { get; set; } = string.Empty;
    public string NormalizedSearchName { get; set; } = string.Empty;
    public AuthorIdentityStatus Status { get; set; }
    public long Revision { get; set; }
    public int? MergedIntoAuthorId { get; set; }
}

/// <summary>
/// Revision and ownership of the entire ordered credit list. This also
/// protects an intentional removal (including an empty manual list).
/// </summary>
public sealed class AudiobookAuthorState
{
    public int AudiobookId { get; set; }
    public long Revision { get; set; }
    public bool ManualCreditsProtected { get; set; }
}

public sealed class AudiobookAuthor
{
    // Generated when the credit is first persisted; never derived from its position.
    public Guid Id { get; set; }
    public int AudiobookId { get; set; }
    public int AuthorId { get; set; }
    public string CreditedName { get; set; } = string.Empty;
    public int Position { get; set; }
    public AuthorCreditOwnership Ownership { get; set; }
}

public sealed class AuthorExternalIdentifier
{
    public int Id { get; set; }
    public int AuthorId { get; set; }
    public string Provider { get; set; } = string.Empty;
    public string Region { get; set; } = string.Empty;
    public string Identifier { get; set; } = string.Empty;
    public AuthorIdentifierEvidence Evidence { get; set; }
    public DateTime? VerifiedAt { get; set; }
}
