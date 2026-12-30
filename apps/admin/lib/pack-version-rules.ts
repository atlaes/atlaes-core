import type { PackSupersedeReason, PackVersion } from './pack-versions-api';

/** Texts of the pack history on the claim page. Pure, tested. */
const REASONS: Record<PackSupersedeReason, string> = {
  reference_changed: 'the Aktenzeichen changed',
  pack_reset: 'the case data or a document changed',
  release_withdrawn: 'the case was stopped or taken back from the firm',
  route_changed: 'the handling route changed',
};

export function packVersionState(v: Pick<PackVersion, 'state'>): {
  tone: 'good' | 'info' | 'neutral';
  text: string;
} {
  if (v.state === 'posted') return { tone: 'good', text: 'Posted' };
  if (v.state === 'current') return { tone: 'info', text: 'Current' };
  return { tone: 'neutral', text: 'Replaced' };
}

/** Lines under a version, oldest event first. */
export function packVersionLines(
  v: Pick<
    PackVersion,
    | 'generatedAt'
    | 'firstDownloadedAt'
    | 'downloads'
    | 'lastDownloadedAt'
    | 'supersededAt'
    | 'supersededBy'
    | 'supersededReason'
    | 'supersededNote'
    | 'postedRecordedAt'
  >,
  date: (iso: string) => string
): string[] {
  const lines = [`Built ${date(v.generatedAt)}`];
  if (!v.firstDownloadedAt) lines.push('Never given to the firm');
  else if (v.downloads && v.lastDownloadedAt)
    lines.push(
      `Downloaded ${v.downloads === 1 ? 'once' : `${v.downloads} times`}, last ${date(v.lastDownloadedAt)}`
    );
  else lines.push(`Given to the firm ${date(v.firstDownloadedAt)}`);
  if (v.supersededAt) {
    const why = v.supersededReason ? `: ${REASONS[v.supersededReason]}` : '';
    const by = v.supersededBy ? ` (${v.supersededBy})` : '';
    lines.push(`Replaced ${date(v.supersededAt)}${why}${by}`);
    if (v.supersededNote) lines.push(`Note: ${v.supersededNote}`);
  }
  if (v.postedRecordedAt)
    lines.push(`Posting recorded ${date(v.postedRecordedAt)}`);
  return lines;
}

/**
 * The firm has a pack that was replaced and has not taken the new one:
 * it could still post the old one.
 */
export const firmHoldsOldPack = (
  versions: Pick<PackVersion, 'state' | 'firstDownloadedAt'>[]
): boolean =>
  !versions.some(
    (v) =>
      v.state === 'posted' || (v.state === 'current' && v.firstDownloadedAt)
  ) && versions.some((v) => v.state === 'superseded' && v.firstDownloadedAt);
