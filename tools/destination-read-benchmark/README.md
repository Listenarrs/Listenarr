# Destination candidate read benchmark

Run from the repository root:

```powershell
dotnet run --project tools/destination-read-benchmark/DestinationReadBenchmark.csproj -c Release
```

This isolated in-memory SQLite fixture compares the unchanged full-catalog query with the destination path projection. It seeds 100, 1,000 and 10,000 books with 4 KiB descriptions, authors, narrators and identifiers. Three warmups precede 30 measured reads per method and size; method order alternates. JSON contains raw durations, managed allocated bytes, GC counts and executed SQL. It does not measure the entire add workflow, storage probes, or lock duration. It never opens an application database.
