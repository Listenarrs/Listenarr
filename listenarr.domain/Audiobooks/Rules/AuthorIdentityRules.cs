/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
namespace Listenarr.Domain.Audiobooks.Rules;

public static class AuthorIdentityRules
{
    /// <summary>
    /// Resolve only a structurally valid redirect chain. Missing records,
    /// cycles and inconsistent status/redirect pairs fail closed.
    /// </summary>
    public static AuthorIdentity? ResolveCanonical(
        int authorId,
        IReadOnlyDictionary<int, AuthorIdentity> identities)
    {
        var visited = new HashSet<int>();
        while (authorId > 0 && visited.Add(authorId)
            && identities.TryGetValue(authorId, out var identity))
        {
            if (identity.Id != authorId)
                return null;

            if (identity.Status == AuthorIdentityStatus.Merged)
            {
                if (identity.MergedIntoAuthorId is not int target)
                    return null;
                authorId = target;
                continue;
            }

            return identity.MergedIntoAuthorId is null
                && identity.Status is AuthorIdentityStatus.Resolved
                    or AuthorIdentityStatus.Unresolved or AuthorIdentityStatus.Conflict
                ? identity : null;
        }

        return null;
    }

    /// <summary>
    /// Legacy projection is intentionally all-or-nothing. Callers must supply
    /// the complete credit list for one book and all potentially competing
    /// verified Audible identifiers in the selected region, not a subset
    /// filtered to the credited authors. Never consume legacy ASIN arrays here.
    /// </summary>
    public static string[] ProjectLegacyAsins(
        int audiobookId,
        IEnumerable<AudiobookAuthor> credits,
        IReadOnlyDictionary<int, AuthorIdentity> identities,
        IEnumerable<AuthorExternalIdentifier> identifiers,
        string region)
    {
        if (audiobookId <= 0 || string.IsNullOrWhiteSpace(region))
            return Array.Empty<string>();

        var ordered = credits.OrderBy(credit => credit.Position).ToArray();
        if (ordered.Any(credit => credit.AudiobookId != audiobookId
            || credit.Id == Guid.Empty || credit.Position < 0
            || string.IsNullOrWhiteSpace(credit.CreditedName))
            || ordered.Select(credit => credit.Id).Distinct().Count() != ordered.Length
            || ordered.Select(credit => credit.Position).Distinct().Count() != ordered.Length)
            return Array.Empty<string>();

        var byOwner = new Dictionary<int, HashSet<string>>();
        var ownersByAsin = new Dictionary<string, HashSet<int>>(StringComparer.Ordinal);

        foreach (var identifier in identifiers)
        {
            if (!string.Equals(identifier.Provider?.Trim(), "audible", StringComparison.OrdinalIgnoreCase)
                || !string.Equals(identifier.Region?.Trim(), region.Trim(), StringComparison.OrdinalIgnoreCase)
                || identifier.VerifiedAt is null
                || identifier.Evidence is not (AuthorIdentifierEvidence.VerifiedProviderCredit
                    or AuthorIdentifierEvidence.ExplicitUserConfirmation))
                continue;

            var asin = identifier.Identifier?.Trim().ToUpperInvariant();
            if (asin is null || asin.Length != 10
                || !asin.All(character => character is >= 'A' and <= 'Z' or >= '0' and <= '9'))
                return Array.Empty<string>();

            var owner = ResolveCanonical(identifier.AuthorId, identities);
            if (owner is null || owner.Status != AuthorIdentityStatus.Resolved)
                return Array.Empty<string>();

            if (!byOwner.TryGetValue(owner.Id, out var values))
                byOwner[owner.Id] = values = new HashSet<string>(StringComparer.Ordinal);
            values.Add(asin);

            if (!ownersByAsin.TryGetValue(asin, out var owners))
                ownersByAsin[asin] = owners = new HashSet<int>();
            owners.Add(owner.Id);
        }

        var result = new List<string>(ordered.Length);
        foreach (var credit in ordered)
        {
            var author = ResolveCanonical(credit.AuthorId, identities);
            if (author is null || author.Status != AuthorIdentityStatus.Resolved
                || !byOwner.TryGetValue(author.Id, out var candidates) || candidates.Count != 1)
                return Array.Empty<string>();

            var asin = candidates.Single();
            if (ownersByAsin[asin].Count != 1)
                return Array.Empty<string>();

            result.Add(asin);
        }

        return result.ToArray();
    }
}
