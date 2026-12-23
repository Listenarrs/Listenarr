namespace Listenarr.Tests.Builders
{
    public class SeriesCacheEntryBuilder
    {
        private readonly SeriesCacheEntry _entry = new()
        {
            SeriesName = "Test Series",
            SeriesNameNormalized = "test series",
            SeriesAsin = "B0SERIES",
            Region = "us"
        };

        public SeriesCacheEntryBuilder WithName(string name)
        {
            _entry.SeriesName = name;
            _entry.SeriesNameNormalized = name.Trim().ToLowerInvariant();
            return this;
        }

        public SeriesCacheEntryBuilder WithAsin(string? asin)
        {
            _entry.SeriesAsin = asin;
            return this;
        }

        public SeriesCacheEntryBuilder WithRegion(string region)
        {
            _entry.Region = region;
            return this;
        }

        public SeriesCacheEntryBuilder WithImageUrl(string? imageUrl)
        {
            _entry.ImageUrl = imageUrl;
            return this;
        }

        public SeriesCacheEntryBuilder WithDescription(string? description)
        {
            _entry.Description = description;
            return this;
        }

        public SeriesCacheEntryBuilder WithCatalogBook(string title)
        {
            _entry.CatalogBooks ??= new List<CachedSeriesCatalogBook>();
            _entry.CatalogBooks.Add(new CachedSeriesCatalogBook { Title = title });
            return this;
        }

        public SeriesCacheEntry Build()
        {
            return _entry;
        }
    }
}
