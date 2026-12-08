/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Search.Audible
{
    public sealed class AudibleAuthorPageCollector
    {
        private readonly AudibleService _audibleService;
        private readonly ILogger<AudibleAuthorPageCollector> _logger;

        public AudibleAuthorPageCollector(AudibleService audibleService, ILogger<AudibleAuthorPageCollector> logger)
        {
            _audibleService = audibleService;
            _logger = logger;
        }

        public async Task<List<AudibleSearchResult>> CollectAsync(
            string author,
            int candidateLimit,
            string region,
            string? language,
            string logContext)
        {
            var aggregated = new List<AudibleSearchResult>();

            // Resolve the author and fetch the catalogue once; callers filter the full list.
            try
            {
                var catalog = await _audibleService.GetAuthorCatalogAsync(author, region, language);
                aggregated.AddRange(catalog?.Results ?? Enumerable.Empty<AudibleSearchResult>());
            }
            catch (Exception exCatalog) when (exCatalog is not OperationCanceledException && exCatalog is not OutOfMemoryException && exCatalog is not StackOverflowException)
            {
                _logger.LogDebug(exCatalog, "Failed fetching audible author catalogue for author {Author}", author);
            }

            _logger.LogInformation(
                "Audible {Context}: fetched author catalogue once for '{Author}': aggregated={AggregatedCount}, candidateLimit={CandidateLimit}",
                logContext,
                author,
                aggregated.Count,
                candidateLimit);

            return aggregated;
        }
    }
}
