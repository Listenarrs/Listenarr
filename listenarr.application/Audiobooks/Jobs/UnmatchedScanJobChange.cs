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
namespace Listenarr.Application.Audiobooks.Jobs
{
    // A job the server no longer holds and the pages must be told of: it was Replaced by the new scan of
    // its folder (replacedBy names it) or Expired (retention or cap). Not made for a Failed or Canceled
    // job the purge drops: its end was announced when it happened, and its record keeps that state
    public sealed record UnmatchedScanJobChange(Guid JobExternalId, string Status, Guid? ReplacedBy);
}
