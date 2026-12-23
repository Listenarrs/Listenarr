namespace Listenarr.Tests.Builders
{
    public class AudnexusAuthorResponseBuilder
    {
        private readonly AudnexusAuthorResponse _author = new()
        {
            Asin = "A0TEST",
            Name = "Test Author",
            Region = "us"
        };

        public AudnexusAuthorResponseBuilder WithAsin(string value)
        {
            _author.Asin = value;
            return this;
        }

        public AudnexusAuthorResponseBuilder WithName(string value)
        {
            _author.Name = value;
            return this;
        }

        public AudnexusAuthorResponseBuilder WithImage(string? value)
        {
            _author.Image = value;
            return this;
        }

        public AudnexusAuthorResponseBuilder WithDescription(string? value)
        {
            _author.Description = value;
            return this;
        }

        public AudnexusAuthorResponseBuilder WithSimilarAuthor(string asin, string name)
        {
            _author.Similar ??= new List<AudnexusSimilarAuthor>();
            _author.Similar.Add(new AudnexusSimilarAuthor { Asin = asin, Name = name });
            return this;
        }

        public AudnexusAuthorResponse Build()
        {
            return _author;
        }
    }
}
