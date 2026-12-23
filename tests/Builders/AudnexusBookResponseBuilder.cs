namespace Listenarr.Tests.Builders
{
    public class AudnexusBookResponseBuilder
    {
        private readonly AudnexusBookResponse _book = new()
        {
            Asin = "B0TESTASIN",
            Title = "Test Audiobook",
            Region = "us"
        };

        public AudnexusBookResponseBuilder WithAsin(string value)
        {
            _book.Asin = value;
            return this;
        }

        public AudnexusBookResponseBuilder WithTitle(string value)
        {
            _book.Title = value;
            return this;
        }

        public AudnexusBookResponseBuilder WithImage(string? value)
        {
            _book.Image = value;
            return this;
        }

        public AudnexusBookResponseBuilder WithIsbn(string? value)
        {
            _book.Isbn = value;
            return this;
        }

        public AudnexusBookResponseBuilder WithDescription(string? value)
        {
            _book.Description = value;
            return this;
        }

        public AudnexusBookResponse Build()
        {
            return _book;
        }
    }
}
