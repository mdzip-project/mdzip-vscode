import type { MdzipWebImageDownloadResult, MdzipWebImageFailureReason } from '@mdzip/editor';

// The words for Download Web Images..., kept as MDZip Studio says them
// (mdzip-studio src/app/core/web-images.ts). Free of vscode so it's unit-testable.

/** "6 images" / "1 image". */
export function imageCount(count: number): string {
  return `${count} image${count === 1 ? '' : 's'}`;
}

/** Why one image couldn't be copied, in plain words. */
export function webImageFailureText(reason: MdzipWebImageFailureReason, status?: number): string {
  switch (reason) {
    case 'not-https': return "not a secure (https) address, so it wasn't downloaded";
    case 'local-address': return 'on this computer or your local network';
    case 'not-found': return 'not found' + (status ? ` (${status})` : '');
    case 'refused':
      return status === 429
        ? 'the website said too many requests (429); try again later'
        : 'the website refused' + (status ? ` (${status})` : '');
    case 'server-error': return 'the website had a problem' + (status ? ` (${status})` : '');
    case 'timeout': return 'took too long';
    case 'too-large': return 'too large (over 20 MB)';
    case 'total-too-large': return 'over the 100 MB limit for all images together';
    case 'too-many': return 'over the limit of 200 images';
    case 'not-image': return "what came back isn't an image";
    case 'canceled': return 'canceled';
    case 'network': return "couldn't connect";
  }
}

/** A short line for an address in the failure list: host and path, no scheme or query. */
export function shortImageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const text = `${parsed.host}${parsed.pathname}`;
    return text.length > 70 ? `${text.slice(0, 40)}…${text.slice(-28)}` : text;
  } catch {
    return url;
  }
}

/** The result's first sentence. */
export function webImageResultSummary(result: Pick<MdzipWebImageDownloadResult, 'added' | 'failed'>): string {
  const added = result.added.length;
  const failed = result.failed.length;
  if (!added && !failed) return 'There were no images to download.';
  if (!failed) return `Added ${imageCount(added)} to the file.`;
  const rest = failed === 1
    ? "1 couldn't be added and still loads from the web:"
    : `${failed} couldn't be added and still load from the web:`;
  return added
    ? `Added ${imageCount(added)} to the file. ${rest}`
    : `No images were added. ${rest.replace(/^1 couldn't/, "It couldn't").replace(/^\d+ couldn't/, "They couldn't")}`;
}

/** The failed images, one line each: "host/path: reason". At most `limit` lines, then "…and N more". */
export function webImageFailureLines(
  failed: MdzipWebImageDownloadResult['failed'],
  limit = Number.POSITIVE_INFINITY
): string[] {
  const lines = failed.slice(0, limit).map((item) => `${shortImageUrl(item.url)}: ${webImageFailureText(item.reason, item.status)}`);
  if (failed.length > limit) lines.push(`…and ${failed.length - limit} more`);
  return lines;
}

/** What's said when a document has nothing to download. */
export function noWebImagesMessage(badges: number): string {
  return badges
    ? 'This document has no images from the web to download (status badges stay links).'
    : 'This document has no images from the web.';
}

/** The note that status badges stay links, or '' when there are none. */
export function badgesNote(badges: number): string {
  if (!badges) return '';
  return badges === 1
    ? "1 status badge stays a link, since it's meant to show the latest status."
    : `${badges} status badges stay links, since they're meant to show the latest status.`;
}
