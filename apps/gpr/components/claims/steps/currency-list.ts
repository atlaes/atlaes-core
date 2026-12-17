/**
 * The full ISO 4217 list for the payout step's currency search
 * (GPR-Payout-Fields-v2 flow.inputs: "Full searchable currency list").
 * Whether we can pay a currency out is decided by intake-profiles.ts; a
 * currency outside our coverage (PHP, QAR, …) gets the EUR fallback, so
 * it has to be choosable here.
 */
// prettier-ignore
export const CURRENCY_CODES: readonly string[] = [
  'AED', 'AFN', 'ALL', 'AMD', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN', 'BAM',
  'BBD', 'BDT', 'BHD', 'BIF', 'BMD', 'BND', 'BOB', 'BRL', 'BSD', 'BTN',
  'BWP', 'BYN', 'BZD', 'CAD', 'CDF', 'CHF', 'CLP', 'CNY', 'COP', 'CRC',
  'CUP', 'CVE', 'CZK', 'DJF', 'DKK', 'DOP', 'DZD', 'EGP', 'ERN', 'ETB',
  'EUR', 'FJD', 'FKP', 'GBP', 'GEL', 'GHS', 'GIP', 'GMD', 'GNF', 'GTQ',
  'GYD', 'HKD', 'HNL', 'HTG', 'HUF', 'IDR', 'ILS', 'INR', 'IQD', 'IRR',
  'ISK', 'JMD', 'JOD', 'JPY', 'KES', 'KGS', 'KHR', 'KMF', 'KPW', 'KRW',
  'KWD', 'KYD', 'KZT', 'LAK', 'LBP', 'LKR', 'LRD', 'LSL', 'LYD', 'MAD',
  'MDL', 'MGA', 'MKD', 'MMK', 'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK',
  'MXN', 'MYR', 'MZN', 'NAD', 'NGN', 'NIO', 'NOK', 'NPR', 'NZD', 'OMR',
  'PAB', 'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'PYG', 'QAR', 'RON', 'RSD',
  'RUB', 'RWF', 'SAR', 'SBD', 'SCR', 'SDG', 'SEK', 'SGD', 'SHP', 'SLE',
  'SOS', 'SRD', 'SSP', 'STN', 'SVC', 'SYP', 'SZL', 'THB', 'TJS', 'TMT',
  'TND', 'TOP', 'TRY', 'TTD', 'TWD', 'TZS', 'UAH', 'UGX', 'USD', 'UYU',
  'UZS', 'VES', 'VND', 'VUV', 'WST', 'XAF', 'XCD', 'XOF', 'XPF', 'YER',
  'ZAR', 'ZMW', 'ZWG',
];

interface DisplayNames {
  of(code: string): string | undefined;
}

let names: DisplayNames | null | undefined;

function currencyNames(): DisplayNames | null {
  if (names !== undefined) return names;
  const Ctor = (
    Intl as unknown as {
      DisplayNames?: new (l: string[], o: { type: string }) => DisplayNames;
    }
  ).DisplayNames;
  try {
    names = Ctor ? new Ctor(['en'], { type: 'currency' }) : null;
  } catch {
    names = null;
  }
  return names;
}

/** "AUD · Australian dollar" (the code alone where no name is known). */
export function currencyLabel(code: string): string {
  const c = code.toUpperCase();
  let name: string | undefined;
  try {
    name = currencyNames()?.of(c);
  } catch {
    name = undefined;
  }
  if (!name || name === c) return c;
  return `${c} · ${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}
