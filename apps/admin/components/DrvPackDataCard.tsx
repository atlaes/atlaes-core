'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getDrvPackData,
  setDrvPackData,
  uploadAbmeldung,
  type AbmeldungAttachResult,
  type DrvPackDataState,
  type DrvPackDataValues,
  type DrvPackSex,
} from '@/lib/admin-api';
import { packDataWords } from '@/lib/survivor-pack-rules';
import { chargeKey } from '@/lib/deregistration-surcharge-api';
import {
  DeregistrationChargeNotice,
  useDeregistrationCharge,
} from '@/components/DeregistrationChargeNotice';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';

const SEX_LABEL: Record<DrvPackSex, string> = {
  male: 'Male (männlich)',
  female: 'Female (weiblich)',
  diverse: 'Diverse (divers)',
  none: 'Not stated (ohne Angabe)',
};

interface Form {
  vsnr: string;
  sex: DrvPackSex | '';
  years: string;
  months: string;
  moveOutDate: string;
  germanStreet: string;
  germanPostalCode: string;
  germanCity: string;
}

function toForm(v: DrvPackDataValues): Form {
  const total = v.germanContributionMonths;
  return {
    vsnr: v.vsnr ?? '',
    sex: v.sex ?? '',
    years: total ? String(Math.floor(total / 12)) : '',
    months: total ? String(total % 12) : '',
    moveOutDate: v.moveOutDate ?? '',
    germanStreet: v.germanStreet ?? '',
    germanPostalCode: v.germanPostalCode ?? '',
    germanCity: v.germanCity ?? '',
  };
}

function toValues(f: Form): Partial<DrvPackDataValues> {
  const y = f.years === '' ? 0 : Number(f.years);
  const m = f.months === '' ? 0 : Number(f.months);
  const total = y * 12 + m;
  return {
    vsnr: f.vsnr.trim() || null,
    sex: f.sex || null,
    germanContributionMonths:
      f.years === '' && f.months === '' ? null : total || null,
    moveOutDate: f.moveOutDate || null,
    germanStreet: f.germanStreet.trim() || null,
    germanPostalCode: f.germanPostalCode.trim() || null,
    germanCity: f.germanCity.trim() || null,
  };
}

/**
 * Only the fields ops changed: the backend validates every field it gets,
 * so re-sending an untouched value the wizard stored in an older format
 * (e.g. a VSNR with dashes) would refuse the whole save.
 */
function changedValues(f: Form, initial: Form): Partial<DrvPackDataValues> {
  const next = toValues(f);
  const before = toValues(initial);
  const out: Partial<DrvPackDataValues> = {};
  for (const k of Object.keys(next) as (keyof DrvPackDataValues)[]) {
    if (JSON.stringify(next[k]) !== JSON.stringify(before[k])) {
      (out as Record<string, unknown>)[k] = next[k];
    }
  }
  return out;
}

const FILLED_LABEL: Record<AbmeldungAttachResult['filled'][number], string> = {
  germanStreet: 'street',
  germanPostalCode: 'postal code',
  germanCity: 'city',
  moveOutDate: 'move-out date',
};

/**
 * Upload of the client's Abmeldebestätigung (obtained through the
 * deregistration service, or sent by the client by e-mail). The client can
 * then download it in their account; what OCR reads fills the empty pack
 * fields below.
 */
function AbmeldungUpload({
  claimId,
  onUploaded,
}: {
  claimId: string;
  onUploaded: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const charge = useDeregistrationCharge(claimId);
  // Never preset, also when the client ordered the service: the certificate
  // can be one the client sent. Only a person knows who obtained it.
  const [paidService, setPaidService] = useState(false);
  const upload = useMutation({
    mutationFn: (file: File) => uploadAbmeldung(claimId, file, paidService),
    onSuccess: (result) => {
      setPaidService(false);
      // Null: the upload is saved, only the check of the charge failed.
      if (result.charge)
        queryClient.setQueryData(chargeKey(claimId), result.charge);
      else queryClient.invalidateQueries({ queryKey: chargeKey(claimId) });
      if (fileRef.current) fileRef.current.value = '';
      onUploaded();
    },
  });
  const r = upload.data;

  return (
    <div className="mb-4 rounded-md border border-gray-200 px-3 py-3">
      <p className="text-sm font-medium text-gray-900">
        Deregistration certificate (Abmeldebestätigung)
      </p>
      <p className="mt-0.5 text-xs text-gray-500">
        Upload the certificate when you obtained it for the client or they sent
        it to you. The client can then download it under Documents in their
        account. The address and move-out date are read from it and fill the
        empty fields below.
      </p>
      <label className="mt-2 flex items-start gap-2 text-sm text-gray-800">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={paidService}
          disabled={upload.isPending}
          onChange={(e) => setPaidService(e.target.checked)}
        />
        We obtained it as the paid deregistration service (€50)
      </label>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,image/jpeg,image/png"
          disabled={upload.isPending}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) upload.mutate(file);
          }}
          className="text-sm text-gray-700 file:mr-3 file:rounded-md file:border file:border-gray-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:text-gray-700 hover:file:bg-gray-50"
        />
        {upload.isPending && (
          <span className="text-xs text-gray-500">
            Uploading and reading the certificate…
          </span>
        )}
      </div>
      {r && !upload.isPending && (
        <div className="mt-2 space-y-1 text-sm">
          <p className="text-emerald-800">
            {r.fileName} is on the case and visible to the client.
            {r.filled.length > 0 &&
              ` Filled: ${r.filled.map((f) => FILLED_LABEL[f]).join(', ')}.`}
          </p>
          {r.read && (
            <p className="text-xs text-gray-600">
              Read from the certificate:{' '}
              {[
                r.read.streetAddress,
                [r.read.postalCode, r.read.city].filter(Boolean).join(' '),
              ]
                .filter(Boolean)
                .join(', ') || 'no address'}
              {' · moved out '}
              {r.read.moveOutDate ?? 'date not found'}
            </p>
          )}
          {r.packNote && <p className="text-xs text-amber-800">{r.packNote}</p>}
          <DeregistrationChargeNotice charge={charge.data} />
        </div>
      )}
      {upload.isError && (
        <div className="mt-2">
          <ErrorText
            error={upload.error}
            fallback="Could not upload the certificate"
          />
        </div>
      )}
    </div>
  );
}

/**
 * DRV pack data (VSNR, sex, contribution months, move-out date, last German
 * address) for a GPR case. Shows what the pack builder still misses and
 * lets ops complete it, e.g. when the client skipped the optional SV
 * number or uploaded an Abmeldebestätigung instead of typing the address.
 * Renders nothing for VBL / bAV cases.
 */
export function DrvPackDataCard({
  claimId,
  wrap,
  onChanged,
}: {
  claimId: string;
  wrap: (body: ReactNode) => ReactNode;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const key = ['admin-claim-drv-pack-data', claimId];
  const q = useQuery({ queryKey: key, queryFn: () => getDrvPackData(claimId) });
  const [form, setForm] = useState<Form | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (q.data && form === null) setForm(toForm(q.data.values));
  }, [q.data, form]);

  const save = useMutation({
    mutationFn: (values: Partial<DrvPackDataValues>) =>
      setDrvPackData(claimId, values),
    onSuccess: (s: DrvPackDataState) => {
      queryClient.setQueryData(key, s);
      setForm(toForm(s.values));
      setSaved(true);
      queryClient.invalidateQueries({ queryKey: ['admin-claim', claimId] });
      onChanged?.();
    },
  });

  // Saved on its own so unsaved edits in the form below stay put.
  const waive = useMutation({
    mutationFn: (v: { vsnrWaived?: boolean; leftGermanyUnknown?: boolean }) =>
      setDrvPackData(claimId, v),
    onSuccess: (st: DrvPackDataState) => {
      queryClient.setQueryData(key, st);
      queryClient.invalidateQueries({ queryKey: ['admin-claim', claimId] });
      onChanged?.();
    },
  });

  if (q.isLoading) return null;
  if (q.isError)
    return wrap(
      <ErrorText error={q.error} fallback="Could not load the DRV pack data" />
    );
  const s = q.data;
  if (!s?.applicable || !form) return null;
  const locked = s.frozen || save.isPending;
  const words = packDataWords(s.lateSpouseIsInsured);
  const set = (patch: Partial<Form>) => {
    setSaved(false);
    setForm({ ...form, ...patch });
  };

  return wrap(
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(changedValues(form, toForm(s.values)));
      }}
    >
      <AbmeldungUpload
        claimId={claimId}
        onUploaded={async () => {
          await queryClient.invalidateQueries({ queryKey: key });
          setForm(null);
          setSaved(false);
          queryClient.invalidateQueries({ queryKey: ['admin-claim', claimId] });
          onChanged?.();
        }}
      />
      {words.note && <p className="mb-3 text-xs text-gray-600">{words.note}</p>}
      {s.missing.length > 0 ? (
        <p className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The pack cannot be built yet. Missing: {s.missing.join(', ')}.
        </p>
      ) : (
        <p className="mb-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          Everything the DRV pack needs is on the case.
        </p>
      )}
      {s.frozen && (
        <p className="mb-3 text-xs text-gray-500">
          {s.frozenReason} These values can no longer change.
        </p>
      )}
      <fieldset disabled={locked} className="grid gap-3 sm:grid-cols-2">
        <div>
          <Field
            label={words.vsnr}
            hint={
              s.intake.svNummer
                ? `${words.typed}: ${s.intake.svNummer}`
                : words.notTyped
            }
          >
            <input
              className={inputClass}
              value={form.vsnr}
              onChange={(e) => set({ vsnr: e.target.value.toUpperCase() })}
              placeholder="12 345678 A 012"
            />
          </Field>
          {(!s.values.vsnr || s.vsnrWaivedAt) && (
            <label className="mt-2 flex items-start gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={!!s.vsnrWaivedAt}
                disabled={waive.isPending}
                onChange={(e) => waive.mutate({ vsnrWaived: e.target.checked })}
              />
              <span>
                Send without an insurance number
                <span className="block text-xs text-gray-500">
                  The client has none and it cannot be found. The DRV finds the
                  account from the name, date and place of birth and the last
                  German address. The forms leave the field empty and the
                  letters say “nicht bekannt”.
                </span>
              </span>
            </label>
          )}
          {waive.isError && (
            <ErrorText error={waive.error} fallback="Could not save" />
          )}
        </div>
        <Field
          label={words.sex}
          hint={
            s.intake.gender
              ? `Passport step: ${s.intake.gender}`
              : 'Not given in the passport step'
          }
        >
          <select
            className={inputClass}
            value={form.sex}
            onChange={(e) => set({ sex: e.target.value as DrvPackSex | '' })}
          >
            <option value="">Select</option>
            {(Object.keys(SEX_LABEL) as DrvPackSex[]).map((k) => (
              <option key={k} value={k}>
                {SEX_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="German contribution time" hint={words.months}>
          <div className="flex gap-2">
            <input
              className={inputClass}
              type="number"
              min={0}
              max={50}
              value={form.years}
              onChange={(e) => set({ years: e.target.value })}
              placeholder="Years"
              aria-label="Years"
            />
            <input
              className={inputClass}
              type="number"
              min={0}
              max={11}
              value={form.months}
              onChange={(e) => set({ months: e.target.value })}
              placeholder="Months"
              aria-label="Months"
            />
          </div>
        </Field>
        <Field label={words.leftGermany}>
          <input
            className={inputClass}
            type="date"
            value={form.moveOutDate}
            onChange={(e) => set({ moveOutDate: e.target.value })}
          />
          {s.lateSpouseIsInsured && !s.values.moveOutDate && (
            <span className="mt-2 flex items-start gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                className="mt-0.5"
                aria-label="Never left Germany, or the day is not known"
                checked={!!s.leftGermanyUnknown}
                disabled={waive.isPending}
                onChange={(e) =>
                  waive.mutate({ leftGermanyUnknown: e.target.checked })
                }
              />
              Never left Germany, or the day is not known (stays empty)
            </span>
          )}
        </Field>
        <Field label={words.street}>
          <input
            className={inputClass}
            value={form.germanStreet}
            onChange={(e) => set({ germanStreet: e.target.value })}
          />
        </Field>
        <div className="grid grid-cols-[1fr_2fr] gap-2">
          <Field label="Postal code">
            <input
              className={inputClass}
              value={form.germanPostalCode}
              onChange={(e) => set({ germanPostalCode: e.target.value })}
            />
          </Field>
          <Field label="City">
            <input
              className={inputClass}
              value={form.germanCity}
              onChange={(e) => set({ germanCity: e.target.value })}
            />
          </Field>
        </div>
      </fieldset>
      {!s.frozen && (
        <div className="mt-3 flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={locked}>
            {save.isPending ? 'Saving…' : 'Save pack data'}
          </Button>
          {saved && !save.isPending && (
            <span className="text-xs text-emerald-700">Saved</span>
          )}
        </div>
      )}
      {save.isError && (
        <div className="mt-2">
          <ErrorText
            error={save.error}
            fallback="Could not save the pack data"
          />
        </div>
      )}
    </form>
  );
}
