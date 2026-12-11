/**
 * Header helpers shared by the SES senders. SES rejects a raw non-ASCII
 * display name in `Source` (InvalidParameterValue), so names like
 * "Johannes Kühn" or anything with an em-dash have to be RFC 2047 encoded.
 */

/** RFC 2047 encoded-word for non-ASCII header text. */
export function encodeHeader(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

/** "Name <address>" with the display name quoted or encoded as needed. */
export function mailbox(name: string, address: string): string {
  const enc = encodeHeader(name);
  const quoted =
    enc === name && /[^A-Za-z0-9 ]/.test(name)
      ? `"${name.replace(/(["\\])/g, '\\$1')}"`
      : enc;
  return `${quoted} <${address}>`;
}
