import { useEffect, useRef, useState } from "react";
import { clinicalLanguage, clinicalTranslationResult, type ClinicalTranslation } from "../../../../../packages/shared/prune-clinical";
import { staffApi } from "@/lib/staffApi";

const labels = {
  "en-IN": "English",
  "hi-IN": "हिन्दी",
  "pa-IN": "ਪੰਜਾਬੀ",
  "ta-IN": "தமிழ்",
  "te-IN": "తెలుగు",
};

export function OpdClinicalTranslation({ encounterId, hasSignedNote, medicines }: {
  encounterId: string;
  hasSignedNote?: boolean;
  medicines?: { id: string; brand: string; hasVerifiedAlternative: boolean }[];
}) {
  const [language, setLanguage] = useState<keyof typeof labels>("hi-IN");
  const [draft, setDraft] = useState<ClinicalTranslation>();
  const [skuId, setSkuId] = useState(medicines?.[0]?.id ?? "");
  const chosenMedicine = medicines?.find((medicine) => medicine.id === skuId);
  const [accepted, setAccepted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [recoveryUnavailable, setRecoveryUnavailable] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  async function translate(kind: "translate-symptoms" | "translate-note" | "explain-recovery" | "explain-medicine" | "fallback-recovery") {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setDraft(undefined);
    setAccepted(false);
    setError("");
    setRecoveryUnavailable(false);
    setPending(true);
    try {
      const result = await staffApi<unknown>(`/prune/clinical/${kind}`, {
        method: "POST", body: JSON.stringify({ encounterId, targetLanguage: language, ...(medicines ? { skuId } : {}) }), signal: controller.signal,
      });
      const next = clinicalTranslationResult.parse(result);
      if (!controller.signal.aborted) setDraft(next);
    } catch {
      if (!controller.signal.aborted) {
        setError("Translation is unavailable. Review the original source.");
        if (kind === "explain-recovery") setRecoveryUnavailable(true);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  async function reviewDraft() {
    if (!draft || pending || request.current) return;
    if (!draft.receipt) {
      setAccepted(true);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPending(true);
    try {
      const publishing = draft.reference.field === "signedDirections";
      await staffApi(publishing ? "/prune/clinical/publish-recovery" : "/prune/clinical/review-translation", {
        method: "POST",
        body: JSON.stringify({
          encounterId, targetLanguage: draft.targetLanguage, translation: draft.translation, receipt: draft.receipt,
          ...(publishing ? { skuId } : {
            capability: draft.reference.field === "reviewNote" ? "translate-note" : "translate-symptoms",
          }),
        }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setAccepted(true);
    } catch {
      if (!controller.signal.aborted) setError("Review could not be recorded. Prepare a fresh draft.");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <details className="rounded-xl border border-[#CEDAD3] p-3 text-sm">
      <summary className="cursor-pointer font-bold">{medicines ? "Signed care explanations" : "Clinical translation"}</summary>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label>
          Translation language
          <select className="mt-1 block rounded-lg border border-[#CEDAD3] p-2" value={language} disabled={pending}
            onChange={(event) => {
              setLanguage(clinicalLanguage.parse(event.target.value));
              setDraft(undefined);
              setAccepted(false);
            }}>
            {clinicalLanguage.options.map((code) => <option value={code} key={code}>{labels[code]}</option>)}
          </select>
        </label>
        {medicines ? (
          <>
            <label>
              Signed medicine
              <select className="mt-1 block rounded-lg border border-[#CEDAD3] p-2" value={skuId} disabled={pending}
                onChange={(event) => {
                  setSkuId(event.target.value);
                  setDraft(undefined);
                  setAccepted(false);
                }}>
                {medicines.map((item) => <option value={item.id} key={item.id}>{item.brand}</option>)}
              </select>
            </label>
            <button type="button" className="jvk-opd-primary-btn min-h-10 px-3 text-sm" disabled={pending || !chosenMedicine}
              onClick={() => void translate("explain-recovery")}>Explain signed recovery instructions</button>
            {chosenMedicine?.hasVerifiedAlternative && (
              <button type="button" className="jvk-opd-primary-btn min-h-10 px-3 text-sm" disabled={pending}
                onClick={() => void translate("explain-medicine")}>Explain verified alternative</button>
            )}
          </>
        ) : (
          <button type="button" className="jvk-opd-primary-btn min-h-10 px-3 text-sm" disabled={pending}
            onClick={() => void translate("translate-symptoms")}>Translate intake symptoms</button>
        )}
        {hasSignedNote && (
          <button type="button" className="jvk-opd-primary-btn min-h-10 px-3 text-sm" disabled={pending}
            onClick={() => void translate("translate-note")}>Translate signed note</button>
        )}
      </div>
      {pending && <p role="status">Preparing translation…</p>}
      {error && (
        <div role="alert" className="mt-2 space-y-2">
          <p>{error}</p>
          {recoveryUnavailable && chosenMedicine && (
            <button
              type="button"
              className="jvk-opd-primary-btn min-h-10 px-3 text-sm"
              disabled={pending}
              onClick={() => void translate("fallback-recovery")}
            >
              Use reviewed template fallback
            </button>
          )}
        </div>
      )}
      {draft && (
        <div className="mt-3 space-y-2">
          <p className="font-medium text-[#243B34]">
            {draft.provenance.provider === "template"
              ? "Reviewed template fallback"
              : draft.provenance.provider === "prune"
                ? "PRUNE AI draft"
                : "Mock-provider draft"}{" "}
            · Clinician review required
          </p>
          <p className="text-xs text-[#556D65]">
            {draft.sourceLanguage} → {draft.targetLanguage} · {draft.provenance.model} ({draft.provenance.promptVersion}) · {draft.reference.field} v{draft.reference.version} · Status: {accepted ? "accepted" : draft.reviewStatus}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <section>
              <h6 className="font-bold">Original source</h6>
              <p data-no-translate lang={draft.sourceLanguage} className="whitespace-pre-wrap break-words">{draft.original}</p>
            </section>
            <section>
              <h6 className="font-bold">Machine translation</h6>
              <p data-no-translate lang={draft.targetLanguage} className="whitespace-pre-wrap break-words">{draft.translation}</p>
            </section>
          </div>
          {draft.warnings.length > 0 && (
            <ul aria-label="Translation validation warnings" className="list-disc pl-5 text-xs text-[#556D65] space-y-0.5">
              {draft.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>
          )}
          <button type="button" className="jvk-opd-primary-btn min-h-10 px-3 text-sm" disabled={accepted || pending}
            onClick={() => void reviewDraft()}>{draft.reference.field === "signedDirections" ? "Publish reviewed explanation" :
              draft.receipt ? "Record clinician review" : "Mark reviewed for this view"}</button>
          {accepted && <p role="status">{draft.reference.field === "signedDirections" ? "Reviewed explanation published." :
              draft.receipt ? "Clinician review recorded." : "Reviewed in this view."}</p>}
        </div>
      )}
    </details>
  );
}
