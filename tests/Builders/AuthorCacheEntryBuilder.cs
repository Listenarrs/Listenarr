namespace Listenarr.Tests.Builders
{
    public class AuthorCacheEntryBuilder
    {
        private readonly AuthorCacheEntry _entry = new()
        {
            AuthorName = "Test Author",
            AuthorNameNormalized = "test author",
            AuthorAsin = "A0TEST",
            Region = "us"
        };

        public AuthorCacheEntryBuilder WithName(string name)
        {
            _entry.AuthorName = name;
            _entry.AuthorNameNormalized = name.Trim().ToLowerInvariant();
            return this;
        }

        public AuthorCacheEntryBuilder WithAsin(string? asin)
        {
            _entry.AuthorAsin = asin;
            return this;
        }

        public AuthorCacheEntryBuilder WithRegion(string region)
        {
            _entry.Region = region;
            return this;
        }

        public AuthorCacheEntryBuilder WithImageUrl(string? imageUrl)
        {
            _entry.ImageUrl = imageUrl;
            return this;
        }

        public AuthorCacheEntryBuilder WithDescription(string? description)
        {
            _entry.Description = description;
            return this;
        }

        public AuthorCacheEntryBuilder WithSimilarAuthor(string asin, string name)
        {
            _entry.SimilarAuthors ??= new List<CachedRelatedAuthor>();
            _entry.SimilarAuthors.Add(new CachedRelatedAuthor { Asin = asin, Name = name });
            return this;
        }

        public AuthorCacheEntry Build()
        {
            return _entry;
        }
    }
}
