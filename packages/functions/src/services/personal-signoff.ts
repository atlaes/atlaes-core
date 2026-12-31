/**
 * The sign-off of a person who took over a client contact: the words as
 * written ("Best regards,", name, role) with their photo beside them.
 */

import { escapeHtml } from './gpr-payout/email-templates/layout';

export interface PersonalSignoff {
  html: string;
  text: string;
}

export function personalSignoff(
  text: string,
  headshotUrl: string | null
): PersonalSignoff {
  const photo = headshotUrl
    ? `<td valign="top" width="64" style="width:64px;padding:0 14px 0 0;"><img src="${escapeHtml(headshotUrl)}" width="56" alt="" style="display:block;width:56px;height:auto;border-radius:8px;border:0;"></td>`
    : '';
  return {
    text,
    html: `<tr><td style="padding:0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${photo}<td valign="top" style="font-family:Inter,Arial,Helvetica,sans-serif;font-size:15px;line-height:23px;color:#181818;">${escapeHtml(text).replace(/\r?\n/g, '<br>')}</td></tr></table></td></tr>`,
  };
}
