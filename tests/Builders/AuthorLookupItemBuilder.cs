namespace Listenarr.Tests.Builders
{
    public class AuthorLookupItemBuilder
    {
        private readonly AuthorLookupItem _author = new()
        {
            Asin = "A0TEST",
            Name = "Test Author",
            Region = "us"
        };

        public AuthorLookupItemBuilder WithAsin(string? value)
        {
            _author.Asin = value;
            return this;
        }

        public AuthorLookupItemBuilder WithName(string value)
        {
            _author.Name = value;
            return this;
        }

        public AuthorLookupItemBuilder WithImage(string? value)
        {
            _author.Image = value;
            return this;
        }

        public AuthorLookupItemBuilder WithRegion(string value)
        {
            _author.Region = value;
            return this;
        }

        public AuthorLookupItemBuilder WithDescription(string? value)
        {
            _author.Description = value;
            return this;
        }

        public AuthorLookupItem Build()
        {
            return _author;
        }
    }
}
