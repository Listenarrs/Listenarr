/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Infrastructure.Persistence.Configurations;

/// <summary>
/// Explicit opt-in model mapping. Do not implement IEntityTypeConfiguration
/// here: the production context scans its assembly for those types. Register
/// this model only alongside the reviewed migration and runtime cutover.
/// </summary>
internal static class AuthorIdentityModel
{
    internal static void Configure(ModelBuilder modelBuilder)
    {
        var authors = modelBuilder.Entity<AuthorIdentity>();
        authors.ToTable("AuthorIdentities", table =>
        {
            table.HasCheckConstraint("CK_AuthorIdentities_Id", "Id > 0");
            table.HasCheckConstraint("CK_AuthorIdentities_Revision", "Revision >= 0");
            table.HasCheckConstraint("CK_AuthorIdentities_Name", "length(trim(DisplayName)) > 0 AND length(trim(NormalizedSearchName)) > 0 AND instr(DisplayName, char(0)) = 0 AND instr(NormalizedSearchName, char(0)) = 0");
            table.HasCheckConstraint("CK_AuthorIdentities_Redirect",
                "(Status IN (0, 1, 2) AND MergedIntoAuthorId IS NULL) OR " +
                "(Status = 3 AND MergedIntoAuthorId IS NOT NULL AND MergedIntoAuthorId <> Id)");
        });
        authors.HasKey(author => author.Id);
        authors.Property(author => author.Id).ValueGeneratedOnAdd();
        authors.Property(author => author.DisplayName).IsRequired();
        authors.Property(author => author.NormalizedSearchName).IsRequired();
        authors.Property(author => author.Revision).IsConcurrencyToken();
        authors.HasIndex(author => author.NormalizedSearchName);
        authors.HasOne<AuthorIdentity>()
            .WithMany()
            .HasForeignKey(author => author.MergedIntoAuthorId)
            .OnDelete(DeleteBehavior.Restrict);

        var states = modelBuilder.Entity<AudiobookAuthorState>();
        states.ToTable("AudiobookAuthorStates", table =>
        {
            table.HasCheckConstraint("CK_AudiobookAuthorStates_Revision", "Revision >= 0");
            table.HasCheckConstraint("CK_AudiobookAuthorStates_Ownership", "ManualCreditsProtected IN (0, 1)");
        });
        states.HasKey(state => state.AudiobookId);
        states.Property(state => state.AudiobookId).ValueGeneratedNever();
        states.Property(state => state.Revision).IsConcurrencyToken();
        states.HasOne<Audiobook>()
            .WithOne()
            .HasForeignKey<AudiobookAuthorState>(state => state.AudiobookId)
            .OnDelete(DeleteBehavior.Cascade);

        var credits = modelBuilder.Entity<AudiobookAuthor>();
        credits.ToTable("AudiobookAuthors", table =>
        {
            table.HasCheckConstraint("CK_AudiobookAuthors_Position", "Position >= 0");
            table.HasCheckConstraint("CK_AudiobookAuthors_Id", "length(Id) = 36 AND instr(Id, char(0)) = 0 AND Id <> '00000000-0000-0000-0000-000000000000'");
            table.HasCheckConstraint("CK_AudiobookAuthors_Name", "length(trim(CreditedName)) > 0 AND instr(CreditedName, char(0)) = 0");
            table.HasCheckConstraint("CK_AudiobookAuthors_Ownership", "Ownership IN (0, 1, 2)");
        });
        credits.HasKey(credit => credit.Id);
        credits.Property(credit => credit.Id).ValueGeneratedNever().UseCollation("NOCASE");
        credits.Property(credit => credit.CreditedName).IsRequired();
        credits.HasIndex(credit => new
        {
            credit.AudiobookId,
            credit.Position
        }).IsUnique();
        credits.HasOne<AudiobookAuthorState>()
            .WithMany()
            .HasForeignKey(credit => credit.AudiobookId)
            .OnDelete(DeleteBehavior.Cascade);
        credits.HasOne<AuthorIdentity>()
            .WithMany()
            .HasForeignKey(credit => credit.AuthorId)
            .OnDelete(DeleteBehavior.Restrict);

        var identifiers = modelBuilder.Entity<AuthorExternalIdentifier>();
        identifiers.ToTable("AuthorExternalIdentifiers", table =>
        {
            table.HasCheckConstraint("CK_AuthorExternalIdentifiers_Provider",
                "length(Provider) > 0 AND instr(Provider, char(0)) = 0 AND Provider NOT GLOB '*[^a-z0-9_-]*'");
            table.HasCheckConstraint("CK_AuthorExternalIdentifiers_Region",
                "length(Region) > 0 AND instr(Region, char(0)) = 0 AND Region NOT GLOB '*[^a-z0-9_-]*'");
            table.HasCheckConstraint("CK_AuthorExternalIdentifiers_Value",
                "length(trim(Identifier)) > 0 AND instr(Identifier, char(0)) = 0 AND Identifier = trim(Identifier)");
            table.HasCheckConstraint("CK_AuthorExternalIdentifiers_AudibleAsin",
                "Provider <> 'audible' OR (length(Identifier) = 10 AND Identifier NOT GLOB '*[^A-Z0-9]*')");
            table.HasCheckConstraint("CK_AuthorExternalIdentifiers_Verified",
                "Evidence IN (1, 2) AND VerifiedAt IS NOT NULL");
        });
        identifiers.HasKey(identifier => identifier.Id);
        identifiers.Property(identifier => identifier.Provider).IsRequired();
        identifiers.Property(identifier => identifier.Region).IsRequired();
        identifiers.Property(identifier => identifier.Identifier).IsRequired();
        identifiers.HasIndex(identifier => new
        {
            identifier.Provider,
            identifier.Region,
            identifier.Identifier
        }).IsUnique();
        identifiers.HasOne<AuthorIdentity>()
            .WithMany()
            .HasForeignKey(identifier => identifier.AuthorId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}
