import type { Audiobook } from '@/types'
import {
  buildLibraryImportSearchParams,
  type LibraryImportSearchCandidate,
} from '@/utils/libraryImportSearch'
import { positiveDuration } from './confidence'
import type { MatchReference } from './bookMatching'

export interface LibraryImportMatchSource extends LibraryImportSearchCandidate {
  detectedDurationSeconds?: number
  detectedNarrator?: string
  detectedNarrators?: string[]
}

export function libraryImportReference(
  item: LibraryImportMatchSource,
  title?: string,
): MatchReference {
  return {
    title: title ?? buildLibraryImportSearchParams({ ...item, detectedAsin: undefined }, 5).title,
    authors: item.detectedAuthor?.trim() ? [item.detectedAuthor] : [],
    narrators: [...(item.detectedNarrators ?? []), item.detectedNarrator].filter(
      (name): name is string => !!name?.trim(),
    ),
    durationSeconds: item.detectedDurationSeconds,
    trustedAsin: item.detectedAsin,
    durationLabel: 'Scanned audio',
  }
}

export function audiobookReference(book: Audiobook): MatchReference {
  const files = book.files ?? []
  let duration: number | undefined =
    files.length && (book.fileCount === undefined || book.fileCount === files.length)
      ? 0
      : undefined
  for (const file of files) {
    const seconds = positiveDuration(file.durationSeconds)
    if (seconds === undefined || duration === undefined) {
      duration = undefined
      break
    }
    duration += seconds
    if (!Number.isFinite(duration)) {
      duration = undefined
      break
    }
  }
  return {
    title: book.title,
    authors: book.authors,
    narrators: book.narrators,
    durationSeconds: duration,
    durationLabel: 'Recorded file duration',
    // The current catalogue ASIN/runtime may be precisely what Repair is correcting.
    // Never promote either to independent file evidence.
  }
}
