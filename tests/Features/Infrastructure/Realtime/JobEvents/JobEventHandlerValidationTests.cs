/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Infrastructure.Realtime.JobEvents;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Realtime.JobEvents;

// What is checked once, when the host starts, about the registered handlers
[Trait("Name", "JobEventHandlerValidationTests")]
[Trait("Category", "Realtime")]
public sealed class JobEventHandlerValidationTests : BaseTests
{
    [Fact]
    public void Validate_ARequestTypeWithoutAPublicConstructor_Fails_NamingTheType()
    {
        var failure = Assert.Throws<InvalidOperationException>(() => JobEventHandlerValidation.Validate([new UnbindableHandler("A")]));

        Assert.Contains(nameof(NoConstructorRequest), failure.Message);
    }

    [Fact]
    public void Validate_TwoHandlersForOneJobType_Fails_NamingTheType()
    {
        var failure = Assert.Throws<InvalidOperationException>(
            () => JobEventHandlerValidation.Validate([new BindableHandler("Twice"), new BindableHandler("Twice")]));

        Assert.Contains("Twice", failure.Message);
    }

    [Fact]
    public void Validate_OneBindableHandlerPerJobType_Passes()
    {
        JobEventHandlerValidation.Validate([new BindableHandler("One"), new BindableHandler("Other")]);
    }

    private sealed record BindableRequest(int Value);

    private sealed record Answer(string Said);

    private sealed class NoConstructorRequest
    {
        private NoConstructorRequest() { }
    }

    private class BindableHandler(string jobType) : IJobEventHandler
    {
        public string JobType => jobType;

        public virtual IReadOnlyList<JobCommandDescriptor> Commands =>
            [JobCommandDescriptor.Create<BindableRequest, Answer>("go", (_, _, _) => Task.FromResult(JobHandlerResult.Ok(new Answer(""))))];

        public IReadOnlyList<JobQueryDescriptor> Queries => [];
    }

    private sealed class UnbindableHandler(string jobType) : BindableHandler(jobType)
    {
        public override IReadOnlyList<JobCommandDescriptor> Commands =>
            [JobCommandDescriptor.Create<NoConstructorRequest, Answer>("go", (_, _, _) => Task.FromResult(JobHandlerResult.Ok(new Answer(""))))];
    }
}
