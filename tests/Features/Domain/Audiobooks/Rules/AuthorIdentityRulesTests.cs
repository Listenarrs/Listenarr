/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Domain.Audiobooks.Rules;

[Trait("Name", nameof(AuthorIdentityRulesTests))]
[Trait("Category", "Domain")]
public sealed class AuthorIdentityRulesTests : BaseTests
{
    private static AuthorIdentity Identity(int id,
        AuthorIdentityStatus status = AuthorIdentityStatus.Resolved, int? redirect = null) =>
        new()
        {
            Id = id,
            DisplayName = "Same Name",
            Status = status,
            MergedIntoAuthorId = redirect
        };

    private static AudiobookAuthor Credit(int owner, int position) =>
        new()
        {
            Id = Guid.NewGuid(),
            AudiobookId = 42,
            AuthorId = owner,
            Position = position,
            CreditedName = "Same Name"
        };

    private static AuthorExternalIdentifier Identifier(int owner, string asin,
        string region = "us", AuthorIdentifierEvidence evidence = AuthorIdentifierEvidence.VerifiedProviderCredit) =>
        new()
        {
            AuthorId = owner,
            Provider = "audible",
            Region = region,
            Identifier = asin,
            Evidence = evidence,
            VerifiedAt = DateTime.UtcNow
        };

    private static Dictionary<int, AuthorIdentity> Map(params AuthorIdentity[] identities) =>
        identities.ToDictionary(identity => identity.Id);

    [Fact]
    public void ResolveCanonical_FollowsRedirectsWithoutRequiringNameMatch()
    {
        var target = Identity(3);
        target.DisplayName = "Corrected Name";
        var identities = Map(Identity(1, AuthorIdentityStatus.Merged, 2),
            Identity(2, AuthorIdentityStatus.Merged, 3), target);

        Assert.Same(target, AuthorIdentityRules.ResolveCanonical(1, identities));
    }

    [Fact]
    public void ResolveCanonical_RejectsCyclesDanglingAndInvalidRedirects()
    {
        Assert.Null(AuthorIdentityRules.ResolveCanonical(1, Map(
            Identity(1, AuthorIdentityStatus.Merged, 2),
            Identity(2, AuthorIdentityStatus.Merged, 1))));
        Assert.Null(AuthorIdentityRules.ResolveCanonical(1, Map(Identity(1, AuthorIdentityStatus.Merged, 99))));
        Assert.Null(AuthorIdentityRules.ResolveCanonical(1, Map(Identity(1, AuthorIdentityStatus.Merged, 1))));
        Assert.Null(AuthorIdentityRules.ResolveCanonical(1, Map(Identity(1, AuthorIdentityStatus.Merged))));
        Assert.Null(AuthorIdentityRules.ResolveCanonical(1, Map(Identity(1, redirect: 2), Identity(2))));
        Assert.Null(AuthorIdentityRules.ResolveCanonical(1, Map(Identity(1, (AuthorIdentityStatus)99))));
    }

    [Fact]
    public void ProjectLegacyAsins_PreservesCreditOrderNotInputOrNameOrder()
    {
        var result = AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { Credit(3, 2), Credit(1, 0), Credit(2, 1) },
            Map(Identity(1), Identity(2), Identity(3)),
            new[] { Identifier(3, "B000000003"), Identifier(1, "b000000001"),
                Identifier(2, "B000000002"), Identifier(2, "B000000099", "uk") }, "US");

        Assert.Equal(new[] { "B000000001", "B000000002", "B000000003" }, result);
    }

    [Fact]
    public void ProjectLegacyAsins_MissingMiddleCreditReturnsEmptyRatherThanCompactedList()
    {
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { Credit(1, 0), Credit(2, 1), Credit(3, 2) },
            Map(Identity(1), Identity(2, AuthorIdentityStatus.Unresolved), Identity(3)),
            new[] { Identifier(1, "B000000001"), Identifier(3, "B000000003") }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_SameNameNeverSubstitutesAnotherIdentity()
    {
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { Credit(2, 0) }, Map(Identity(1), Identity(2)),
            new[] { Identifier(1, "B000000001") }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_RejectsIdentifierClaimedByUncreditedAuthor()
    {
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { Credit(1, 0) }, Map(Identity(1), Identity(2)),
            new[] { Identifier(1, "B000000001"), Identifier(2, "b000000001") }, "us"));
    }

    [Theory]
    [InlineData(AuthorIdentityStatus.Conflict)]
    [InlineData(AuthorIdentityStatus.Unresolved)]
    public void ProjectLegacyAsins_OnlyBlocksCompetingClaimsFromUnresolvedOwners(AuthorIdentityStatus status)
    {
        var credits = new[] { Credit(1, 0) };
        var identities = Map(Identity(1), Identity(2, status));

        Assert.Equal(new[] { "B000000001" }, AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { Identifier(1, "B000000001"), Identifier(2, "B000000002") }, "us"));
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { Identifier(1, "B000000001"), Identifier(2, "B000000001") }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_OnlyBlocksCompetingClaimsFromMissingOwners()
    {
        var credits = new[] { Credit(1, 0) };
        var identities = Map(Identity(1));

        Assert.Equal(new[] { "B000000001" }, AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { Identifier(1, "B000000001"), Identifier(99, "B000000099") }, "us"));
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { Identifier(1, "B000000001"), Identifier(99, "B000000001") }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_MalformedClaimBlocksItsOwnerButNotUnrelatedCredits()
    {
        var credits = new[] { Credit(1, 0) };
        var identities = Map(Identity(1), Identity(2));

        Assert.Equal(new[] { "B000000001" }, AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { Identifier(1, "B000000001"), Identifier(2, "invalid") }, "us"));
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { Identifier(1, "B000000001"), Identifier(1, "invalid") }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_RejectsConflictingIdentifiersAndUnverifiedHints()
    {
        var credits = new[] { Credit(1, 0) };
        var identities = Map(Identity(1));
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { Identifier(1, "B000000001"), Identifier(1, "B000000002") }, "us"));
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { Identifier(1, "B000000001", evidence: AuthorIdentifierEvidence.Unverified) }, "us"));
        var withoutVerificationTime = Identifier(1, "B000000001");
        withoutVerificationTime.VerifiedAt = null;
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42, credits, identities,
            new[] { withoutVerificationTime }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_FollowsMergedIdentityAndDeduplicatesSameOwnerClaims()
    {
        Assert.Equal(new[] { "B000000001" }, AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { Credit(1, 0) }, Map(Identity(1, AuthorIdentityStatus.Merged, 2), Identity(2)),
            new[] { Identifier(1, "B000000001"), Identifier(2, "B000000001") }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_RejectsMalformedAsinAndDuplicateCreditPositions()
    {
        var identities = Map(Identity(1));
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { Credit(1, 0) }, identities,
            new[] { Identifier(1, "B0000-0001") }, "us"));
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { Credit(1, 0), Credit(1, 0) }, identities,
            new[] { Identifier(1, "B000000001") }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_RejectsGappedPositionsAndDuplicateCreditIds()
    {
        var first = Credit(1, 0);
        var third = Credit(3, 2);
        var identities = Map(Identity(1), Identity(3));
        var identifiers = new[] { Identifier(1, "B000000001"), Identifier(3, "B000000003") };

        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { first, third }, identities, identifiers, "us"));

        third.Position = 1;
        third.Id = first.Id;
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { first, third }, identities, identifiers, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_RejectsUnicodeCharactersBeforeNormalization()
    {
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { Credit(1, 0) }, Map(Identity(1)),
            new[] { Identifier(1, "B00000000ſ") }, "us"));
    }

    [Fact]
    public void ProjectLegacyAsins_RejectsCreditsFromDifferentBooks()
    {
        var credit = Credit(1, 0);
        credit.AudiobookId = 99;
        Assert.Empty(AuthorIdentityRules.ProjectLegacyAsins(42,
            new[] { credit }, Map(Identity(1)),
            new[] { Identifier(1, "B000000001") }, "us"));
    }
}
