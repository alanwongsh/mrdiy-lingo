"use client";

import { errorMessage } from "@/lib/errors";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  autoTranslateArticleLanguages,
  deleteContentTranslationVersion,
  listContentTranslationVersions,
  setContentTranslationStatus,
  submitArticleForReview,
  updateArticle,
} from "@/lib/actions/press";
import type {
  Content,
  ContentLifecycleStatus,
  ContentPublication,
  ContentTranslation,
  ContentTranslationVersion,
  ContentTypeRecord,
  Language,
  ArticleComment,
  PublishLanguageTarget,
  PublishVendorChoice,
  SourceContentFields,
  ToneProfile,
  TranslationStatus,
} from "@/lib/types";
import { emptySourceContent } from "@/lib/types";
import {
  Badge,
  Button,
  Card,
  Field,
  inputClass,
  statusTone,
  textareaClass,
} from "@/components/ui";
import {
  BatchTranslateButton,
  LanguageMultiSelect,
} from "@/components/language-multi-select";
import { ArticleVersionPanel } from "@/components/version-panel";
import { DeleteArticleButton } from "@/components/delete-article-button";
import { ArticleComments } from "@/components/article-comments";
import { HtmlEditor, type HtmlEditorHandle } from "@/components/html-editor";
import { MARKETS } from "@/lib/markets";
import { languageKey, normalizeTargetLanguages } from "@/lib/target-languages";
import { PublishLanguagePicker } from "@/components/article-publish-panel";
import { fromLocalInput, isPublishable, toLocalInput } from "@/lib/publish/schedule";
import { publishArticleNow } from "@/lib/actions/publish";
import { FilterSelect } from "./filter-select";
import { ToneSelect } from "@/components/tone-select";
import { effectiveToneCode } from "@/lib/tones";
import { TranslationQualityPanel } from "@/components/translation-quality-panel";
import { saveReviewedContentTranslation } from "@/lib/actions/quality";
import { applyQualityAction, qualityActionStillOpen } from "@/lib/translation-quality/apply-action";
import type { QualityAction, QualityTargetField } from "@/lib/translation-quality/types";
import { nthIndexOf } from "@/lib/translation-quality/text";
import { DateTimePicker } from "@/components/date-time-picker";
import { useTimeZone } from "@/components/time-zone";
import { formatDateTime } from "@/lib/datetime";

type ArticleWithTranslations = Content & {
  translations: ContentTranslation[];
};

function fieldsFromTranslation(
  t?: ContentTranslation | null
): SourceContentFields {
  if (!t) return emptySourceContent();
  return {
    title: t.title,
    summary: t.summary,
    body: t.body,
    seo_title: t.seo_title,
    seo_description: t.seo_description,
  };
}

function CopyFieldButton({
  text,
  copied,
  label,
  onCopy,
}: {
  text: string;
  copied: boolean;
  label: string;
  onCopy: () => void;
}) {
  const name = copied ? "Copied" : `Copy ${label.toLowerCase()}`;
  return (
    <button
      type="button"
      className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-white hover:text-slate-900 disabled:opacity-40"
      aria-label={name}
      title={name}
      disabled={!text.trim()}
      onClick={onCopy}
    >
      {copied ? (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15V5a2 2 0 0 1 2-2h10" />
        </svg>
      )}
    </button>
  );
}

function writeClipboard(text: string): Promise<void> {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.focus();
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (copied) return Promise.resolve();
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  return Promise.reject(new Error("Could not copy."));
}

function resolveTargets(
  codes: string[],
  languages: Language[],
  source: string
) {
  return normalizeTargetLanguages(
    codes,
    source,
    languages.map((language) => language.code)
  );
}

function findLanguage(languages: Language[], code: string) {
  const key = languageKey(code);
  return languages.find((language) => languageKey(language.code) === key);
}

function findTranslation(
  translations: ContentTranslation[],
  code: string
) {
  const key = languageKey(code);
  return translations.find((row) => languageKey(row.language_code) === key);
}

const DRAFT_STATUSES = ["DRAFT", "REVIEW"] as const;

function isLifecycleStatus(value: string): value is ContentLifecycleStatus {
  return (
    value === "DRAFT" ||
    value === "TRANSLATING" ||
    value === "REVIEW" ||
    value === "APPROVED" ||
    value === "PUBLISHING" ||
    value === "PUBLISHED"
  );
}

function lifecycleChoices(
  canApprove: boolean,
  current: ContentLifecycleStatus
): ContentLifecycleStatus[] {
  const choices: ContentLifecycleStatus[] = [...DRAFT_STATUSES];
  if (canApprove) {
    choices.push("APPROVED");
    // The scheduler sets PUBLISHING. It is listed only so the current value shows.
    if (current === "PUBLISHING") choices.push("PUBLISHING");
    choices.push("PUBLISHED");
  } else if (current === "APPROVED" || current === "PUBLISHING" || current === "PUBLISHED") {
    choices.push(current);
  }
  return choices;
}

export function ArticleEditor({
  applicationId,
  article,
  languages,
  contentTypes,
  tones,
  actor,
  canApprove,
  comments,
  commentsError,
  initialLanguage,
  publishVendors,
  publishTargets,
  publications,
  publishReady,
  publishNotice,
  publishEnabled,
  allowedMarkets = null,
}: {
  applicationId: string;
  article: ArticleWithTranslations;
  languages: Language[];
  contentTypes: ContentTypeRecord[];
  /** Every tone in the app. Empty before migration 034, which hides the tone controls. */
  tones: ToneProfile[];
  actor: { username: string; name: string } | null;
  canApprove: boolean;
  comments: ArticleComment[];
  commentsError?: string;
  initialLanguage?: string;
  publishVendors: PublishVendorChoice[];
  publishTargets: PublishLanguageTarget[];
  publications: ContentPublication[];
  publishReady: boolean;
  publishNotice?: string;
  /** False while publishing is switched off: no publish time or provider controls. */
  publishEnabled: boolean;
  /** Countries from the person's business units. Null means every country. */
  allowedMarkets?: string[] | null;
}) {
  const router = useRouter();
  const timeZone = useTimeZone();
  const [pending, startTransition] = useTransition();
  const [isTranslating, setIsTranslating] = useState(false);
  const [translatingLabel, setTranslatingLabel] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(true);
  const [editingOpen, setEditingOpen] = useState(true);
  const [status, setStatus] = useState(article.status);
  const [contentType, setContentType] = useState(article.content_type);
  const [tone, setTone] = useState(article.tone ?? "");
  // Sent only once tones exist, so saving works before migration 034.
  const toneChange = tones.length > 0 ? { tone: tone || null } : {};
  const typeRecord = contentTypes.find((type) => type.code === contentType);
  const toneName = (code: string | null | undefined) =>
    tones.find((item) => item.code === code)?.name ?? code ?? "";
  // UTC; converted to the viewer's zone only at the picker.
  const [scheduledPublishAt, setScheduledPublishAt] = useState<string | null>(
    article.scheduled_publish_at ?? null
  );
  const [languageVendors, setLanguageVendors] = useState(publishTargets);
  const [languageSchedule, setLanguageSchedule] = useState(article.language_publish_at);
  const [source, setSource] = useState(article.source_content);
  const [sourceLanguage, setSourceLanguage] = useState(article.source_language);
  const [market, setMarket] = useState(article.market ?? "");
  const initialTargets = resolveTargets(
    article.target_languages ?? [],
    languages,
    article.source_language
  );
  const initialLang =
    initialTargets.find((code) => languageKey(code) === languageKey(initialLanguage ?? "")) ??
    initialTargets[0] ??
    "";
  const [targetLanguages, setTargetLanguages] = useState<string[]>(initialTargets);
  const allTargets = useMemo(
    () =>
      languages.filter(
        (language) => languageKey(language.code) !== languageKey(sourceLanguage)
      ),
    [languages, sourceLanguage]
  );
  const [targetLang, setTargetLang] = useState(initialLang);
  const commentLanguages = useMemo(() => {
    const codes = new Set(
      [sourceLanguage, ...targetLanguages].map((code) => languageKey(code))
    );
    const scoped = languages.filter((language) =>
      codes.has(languageKey(language.code))
    );
    return scoped.length > 0 ? scoped : languages;
  }, [languages, sourceLanguage, targetLanguages]);
  const [draft, setDraft] = useState<SourceContentFields>(() =>
    fieldsFromTranslation(findTranslation(article.translations, initialLang))
  );
  const [bodyEpoch, setBodyEpoch] = useState(0);
  const [versions, setVersions] = useState<ContentTranslationVersion[]>([]);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [acceptedActionIds, setAcceptedActionIds] = useState<string[]>([]);
  const [ignoredActionIds, setIgnoredActionIds] = useState<string[]>([]);
  const [localHandledIds, setLocalHandledIds] = useState<string[]>([]);
  const [qualityRunId, setQualityRunId] = useState<string | null>(null);
  const [scorePreview, setScorePreview] = useState<{
    field: QualityTargetField;
    text: string;
    /** Which match of the text: 1 is the second one. */
    occurrence?: number;
  } | null>(null);
  const [scrollRequest, setScrollRequest] = useState(0);
  const titleRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const sourceBodyRef = useRef<HtmlEditorHandle>(null);
  const historyRef = useRef<HTMLDivElement>(null);

  function copyField(key: string, text: string, label: string) {
    return (
      <CopyFieldButton
        text={text}
        copied={copied === key}
        label={label}
        onCopy={() => {
          void writeClipboard(text)
            .then(() => {
              setError("");
              setCopied(key);
              window.setTimeout(
                () => setCopied((current) => (current === key ? "" : current)),
                2000
              );
            })
            .catch(() => setError(`Could not copy the ${label.toLowerCase()}.`));
        }}
      />
    );
  }

  const sourceLang = findLanguage(languages, sourceLanguage);
  const editingCode =
    targetLanguages.find((code) => languageKey(code) === languageKey(targetLang)) ??
    "";
  const targetMeta = findLanguage(languages, editingCode);
  const targetTranslation = findTranslation(article.translations, editingCode);
  const langStatus: TranslationStatus =
    targetTranslation?.status ?? "MISSING";
  const savedFields = fieldsFromTranslation(targetTranslation);
  const isDirty =
    draft.title !== savedFields.title ||
    draft.summary !== savedFields.summary ||
    draft.body !== savedFields.body;
  const hasSavedContent = Boolean(
    targetTranslation &&
      (savedFields.title || savedFields.summary || savedFields.body)
  );

  // Approving the article approves languages that have a translation. The rest will not publish.
  const releasedNow = isPublishable(article.status);
  const heldBack = isPublishable(status)
    ? article.target_languages.filter((code) => {
        const row = findTranslation(article.translations, code);
        if (!row) return true;
        if (row.status === "APPROVED") return false;
        return releasedNow || !(row.title.trim() || row.summary.trim() || row.body.trim());
      })
    : [];

  const statuses = useMemo(
    () =>
      allTargets.map((language) => ({
        code: language.code,
        status:
          findTranslation(article.translations, language.code)?.status ??
          ("MISSING" as TranslationStatus),
      })),
    [allTargets, article.translations]
  );

  function onTargetsChange(codes: string[]) {
    const resolved = resolveTargets(codes, languages, sourceLanguage);
    setTargetLanguages(resolved);
    setTargetLang((current) => {
      const match = resolved.find((code) => languageKey(code) === languageKey(current));
      return match ?? resolved[0] ?? "";
    });
  }

  // Re-seed from the saved article during render when it (or its inputs) change.
  const [seenArticle, setSeenArticle] = useState({ article, languages, publishTargets });
  if (
    seenArticle.article !== article ||
    seenArticle.languages !== languages ||
    seenArticle.publishTargets !== publishTargets
  ) {
    setSeenArticle({ article, languages, publishTargets });
    setStatus(article.status);
    setContentType(article.content_type);
    setTone(article.tone ?? "");
    setScheduledPublishAt(article.scheduled_publish_at ?? null);
    setLanguageSchedule(article.language_publish_at);
    setLanguageVendors(publishTargets);
    setSource(article.source_content);
    setSourceLanguage(article.source_language);
    setMarket(article.market ?? "");
    const resolved = resolveTargets(
      article.target_languages ?? [],
      languages,
      article.source_language
    );
    setTargetLanguages(resolved);
    setTargetLang((current) => {
      const match = resolved.find((code) => languageKey(code) === languageKey(current));
      if (match) return match;
      return resolved[0] ?? "";
    });
  }

  const [seenSource, setSeenSource] = useState({ sourceLanguage, allTargets });
  if (seenSource.sourceLanguage !== sourceLanguage || seenSource.allTargets !== allTargets) {
    setSeenSource({ sourceLanguage, allTargets });
    setTargetLanguages((prev) => {
      const next = prev.filter((code) => languageKey(code) !== languageKey(sourceLanguage));
      return next.length === prev.length ? prev : next;
    });
    setTargetLang((current) => {
      if (languageKey(current) !== languageKey(sourceLanguage)) return current;
      return allTargets[0]?.code ?? "";
    });
  }

  const translationToken = `${editingCode}:${targetTranslation?.id ?? ""}:${targetTranslation?.updated_at ?? ""}`;
  const translationTokenRef = useRef<string | null>(null);

  useEffect(() => {
    // Skip first run — draft already seeded from useState so we don't remount TipTap.
    if (translationTokenRef.current === null) {
      translationTokenRef.current = translationToken;
      return;
    }
    if (translationTokenRef.current === translationToken) return;
    translationTokenRef.current = translationToken;
    setDraft(fieldsFromTranslation(targetTranslation));
    setBodyEpoch((n) => n + 1);
    setShowHistory(false);
    setVersions([]);
    setHistoryError("");
    setAcceptedActionIds([]);
    setIgnoredActionIds([]);
    setLocalHandledIds([]);
    setQualityRunId(null);
  }, [translationToken, targetTranslation]);

  useEffect(() => {
    if (!showHistory) return;
    historyRef.current?.scrollIntoView({ block: "nearest" });
  }, [showHistory]);

  function loadHistory() {
    setShowHistory(true);
    setHistoryError("");
    setHistoryLoading(true);
    setVersions([]);

    startTransition(async () => {
      try {
        if (!targetTranslation?.id) {
          setVersions([]);
          return;
        }
        setVersions(await listContentTranslationVersions(targetTranslation.id));
      } catch (err) {
        setHistoryError(
          errorMessage(err, "Failed to load history")
        );
      } finally {
        setHistoryLoading(false);
      }
    });
  }

  // Approved languages are kept as they are, so only the rest are sent, counted and named.
  const toTranslate = targetLanguages.filter(
    (code) =>
      languageKey(code) !== languageKey(sourceLanguage) &&
      findTranslation(article.translations, code)?.status !== "APPROVED"
  );
  const keptApproved = targetLanguages.filter(
    (code) =>
      languageKey(code) !== languageKey(sourceLanguage) &&
      findTranslation(article.translations, code)?.status === "APPROVED"
  );

  function runBatchTranslate() {
    if (toTranslate.length === 0) return;
    setError("");
    setIsTranslating(true);
    setTranslatingLabel(
      toTranslate
        .map((code) => findLanguage(languages, code)?.name ?? code)
        .join(", ")
    );
    // Prefer TipTap's live HTML — React state can be emptied by editor sync bugs.
    const liveBody =
      sourceBodyRef.current?.getHTML()?.trim() ||
      source.body.trim() ||
      article.source_content.body;
    const sourceFields: SourceContentFields = {
      title: source.title.trim() || article.source_content.title || article.title,
      summary: source.summary.trim() || article.source_content.summary,
      body: liveBody,
      seo_title:
        source.seo_title.trim() ||
        source.title.trim() ||
        article.source_content.seo_title ||
        article.title,
      seo_description:
        source.seo_description.trim() ||
        source.summary.trim() ||
        article.source_content.seo_description,
    };
    if (liveBody && liveBody !== source.body) {
      setSource((s) => ({ ...s, body: liveBody }));
    }
    startTransition(async () => {
      try {
        const results = await autoTranslateArticleLanguages({
          contentId: article.id,
          targetLanguages: toTranslate,
          applicationId,
          sourceLanguage,
          sourceFields,
          ...toneChange,
        });
        const forCurrent = results.find(
          (result) => languageKey(result.language_code) === languageKey(targetLang)
        );
        if (forCurrent) {
          setDraft(fieldsFromTranslation(forCurrent));
          setBodyEpoch((n) => n + 1);
        }
        router.refresh();
      } catch (err) {
        setError(errorMessage(err, "Translate failed"));
      } finally {
        setIsTranslating(false);
        setTranslatingLabel("");
      }
    });
  }

  function assignedProviders() {
    const allowed = new Set(
      [sourceLanguage, ...targetLanguages].map((code) => languageKey(code))
    );
    const rows = languageVendors.filter((row) => allowed.has(languageKey(row.language_code)));
    for (const publication of publications) {
      if (publication.status !== "PUBLISHED") continue;
      if (!allowed.has(languageKey(publication.language_code))) continue;
      const exists = rows.some(
        (row) =>
          row.vendor_id === publication.vendor_id &&
          languageKey(row.language_code) === languageKey(publication.language_code)
      );
      if (!exists) {
        rows.push({
          language_code: publication.language_code,
          vendor_id: publication.vendor_id,
        });
      }
    }
    return rows;
  }

  function publishNow() {
    startTransition(async () => {
      setError("");
      try {
        const result = await publishArticleNow(article.id, applicationId, assignedProviders());
        if (result.notes.length > 0) setError(result.notes.join(" "));
        router.refresh();
      } catch (err) {
        setError(errorMessage(err, "Publish failed"));
      }
    });
  }

  function saveSettings() {
    startTransition(async () => {
      setError("");
      try {
        await updateArticle(article.id, applicationId, {
          title: article.title,
          slug: article.slug,
          content_type: contentType,
          ...toneChange,
          source_language: sourceLanguage,
          source_content: article.source_content,
          status,
          scheduled_publish_at: scheduledPublishAt,
          ...scheduleChange(),
          target_languages: targetLanguages,
          market: market || null,
          ...(publishReady ? { publish_targets: assignedProviders() } : {}),
        });
        router.refresh();
      } catch (err) {
        setError(errorMessage(err, "Save failed"));
      }
    });
  }

  /** Send per-language times only when they changed, so saving works before migration 018. */
  function scheduleChange(): { language_publish_at?: Record<string, string> } {
    const before = JSON.stringify(article.language_publish_at ?? {});
    return JSON.stringify(languageSchedule) === before ? {} : { language_publish_at: languageSchedule };
  }

  function acceptQualityAction(action: QualityAction, _stored?: boolean, quiet = false) {
    try {
      const next = applyQualityAction(draftRef.current, action);
      draftRef.current = next;
      setDraft(next);
      if (action.targetField === "content") setBodyEpoch((n) => n + 1);
      if (action.proposedText) {
        setScorePreview({ field: action.targetField, text: action.proposedText });
      }
      setAcceptedActionIds((ids) =>
        ids.includes(action.id) ? ids : [...ids, action.id]
      );
      setError("");
    } catch (err) {
      const message =
        errorMessage(err, "Could not apply the suggestion.");
      // Accept all: an earlier suggestion may already have replaced this wording.
      if (quiet && !qualityActionStillOpen(draftRef.current, action)) {
        setAcceptedActionIds((ids) =>
          ids.includes(action.id) ? ids : [...ids, action.id]
        );
        return;
      }
      setError(
        quiet
          ? "Some suggestions could not be applied automatically. They are still open, so edit them by hand."
          : message
      );
    }
  }

  function showScorePreview(target: { field: QualityTargetField; text: string }) {
    setScorePreview(target);
    setScrollRequest((current) => current + 1);
  }

  const scorePreviewRef = useRef(scorePreview);
  scorePreviewRef.current = scorePreview;

  useEffect(() => {
    if (!scrollRequest) return;
    const preview = scorePreviewRef.current;
    if (!preview) return;
    const phrase = preview.text.trim();
    const frame = requestAnimationFrame(() => {
      if (preview.field === "content") {
        document.querySelector(".quality-locate")?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
        return;
      }
      const el = preview.field === "title" ? titleRef.current : summaryRef.current;
      if (!el) return;
      const at = nthIndexOf(el.value.toLowerCase(), phrase.toLowerCase(), preview.occurrence ?? 0);
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      if (at >= 0) {
        el.focus({ preventScroll: true });
        el.setSelectionRange(at, at + phrase.length);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollRequest]);

  function ignoreQualityAction(actionId: string, stored = true) {
    const remember = (ids: string[]) => (ids.includes(actionId) ? ids : [...ids, actionId]);
    if (stored) setIgnoredActionIds(remember);
    else setLocalHandledIds(remember);
  }

  async function persistDraft() {
    if (!editingCode) return;
    const saved = await saveReviewedContentTranslation({
      contentId: article.id,
      languageCode: editingCode,
      fields: {
        ...draft,
        seo_title: draft.seo_title || draft.title,
        seo_description: draft.seo_description || draft.summary,
      },
      applicationId,
      qualityRunId,
      acceptedActionIds: qualityRunId ? acceptedActionIds : [],
      ignoredActionIds: [],
    });
    setAcceptedActionIds([]);
    setIgnoredActionIds([]);
    setLocalHandledIds([]);
    return saved;
  }

  function saveSource() {
    const liveBody = sourceBodyRef.current?.getHTML() ?? source.body;
    startTransition(async () => {
      setError("");
      try {
        await updateArticle(article.id, applicationId, {
          title: source.title || article.title,
          slug: article.slug,
          content_type: contentType,
          ...toneChange,
          source_language: sourceLanguage,
          source_content: {
            ...article.source_content,
            ...source,
            body: liveBody,
          },
          status,
          scheduled_publish_at: scheduledPublishAt,
          ...scheduleChange(),
          target_languages: targetLanguages,
          market: market || null,
          ...(publishReady ? { publish_targets: assignedProviders() } : {}),
        });
        router.refresh();
      } catch (err) {
        setError(errorMessage(err, "Save failed"));
      }
    });
  }

  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <FilterSelect
            fullWidth
            label="Content type"
            value={contentType}
            onChange={(value) => setContentType(value)}
            options={contentTypes.map((type) => ({
              value: type.code,
              label: type.name,
            }))}
            placeholder="Select content type"
          />
          {tones.length > 0 ? (
            <ToneSelect
              tones={tones}
              value={tone}
              onChange={setTone}
              contentType={typeRecord}
            />
          ) : null}
          <FilterSelect
            fullWidth
            label="Source language"
            value={sourceLanguage}
            onChange={(value) => setSourceLanguage(value)}
            options={languages.map((language) => ({
              value: language.code,
              label: language.name,
            }))}
            placeholder="Select source language"
          />
          <FilterSelect
            fullWidth
            label="Market"
            value={market}
            onChange={(value) => setMarket(value)}
            // Only the countries of your business units, plus the current one so it still shows.
            options={MARKETS.filter(
              (item) =>
                allowedMarkets === null ||
                allowedMarkets.includes(item.code) ||
                item.code === article.market
            ).map((item) => ({
              value: item.code,
              label: item.code + " · " + item.name,
            }))}
            placeholder="Select market"
            hideEmptyOption
          />
          <div className="space-y-1.5">
            <FilterSelect
              fullWidth
              label="Lifecycle status"
              value={status}
              onChange={(value) => {
                if (isLifecycleStatus(value)) setStatus(value);
              }}
              options={lifecycleChoices(canApprove, article.status).map((status) => ({
                value: status,
                label: status,
              }))}
              placeholder="Select lifecycle status"
            />
            {heldBack.length > 0 ? (
              <p className="text-xs text-amber-800">
                {releasedNow
                  ? "Not approved, so these will not publish: "
                  : "No translation yet, so these will not publish: "}
                {heldBack
                  .map((code) => findLanguage(languages, code)?.name ?? code)
                  .join(", ")}
              </p>
            ) : null}
          </div>
          {publishEnabled ? (
            <>
              <Field label="Scheduled publish time (all languages)">
                <DateTimePicker
                  ariaLabel="Publish time for all languages"
                  value={toLocalInput(scheduledPublishAt, timeZone)}
                  onChange={(value) => setScheduledPublishAt(fromLocalInput(value, timeZone))}
                />
              </Field>
              <div className="sm:col-span-2 lg:col-span-4">
                <PublishLanguagePicker
                  applicationId={applicationId}
                  languages={languages}
                  sourceLanguage={sourceLanguage}
                  languageCodes={targetLanguages}
                  vendors={publishVendors}
                  selected={languageVendors}
                  publications={publications}
                  ready={publishReady}
                  notice={publishNotice}
                  publishing={pending}
                  onPublish={publishNow}
                  onChange={setLanguageVendors}
                  articleStatus={article.status}
                  scheduledPublishAt={scheduledPublishAt}
                  languageSchedule={languageSchedule}
                  approvedLanguages={article.translations
                    .filter((row) => row.status === "APPROVED")
                    .map((row) => row.language_code)}
                  onScheduleChange={setLanguageSchedule}
                />
              </div>
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
          <span>
            Published:{" "}
            <strong className="font-semibold text-slate-900">
              {article.published_at ? formatDateTime(article.published_at, timeZone) : "—"}
            </strong>
          </span>
          {/* <span className="text-slate-300">·</span>
          <span>
            Set status to PUBLISHED to stamp publish time; other statuses clear
            it.
          </span> */}
          <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={saveSettings}
            >
              Save settings
            </Button>
            <DeleteArticleButton
              applicationId={applicationId}
              contentId={article.id}
              title={article.title}
              redirectTo={`/applications/${applicationId}/articles`}
            />
          </div>
        </div>
      </Card>

      <Card className="space-y-3 p-4">
        <LanguageMultiSelect
          label="Languages"
          sourceLabel={sourceLang?.name ?? sourceLanguage}
          options={allTargets}
          statuses={statuses}
          selected={targetLanguages}
          onSelectedChange={onTargetsChange}
          showEditingSwitcher={false}
          translateAction={
            <BatchTranslateButton
              count={toTranslate.length}
              disabled={pending}
              loading={isTranslating}
              onClick={runBatchTranslate}
            />
          }
        />
        <p className="text-xs text-slate-500">
          AI translation covers text only. Images stay the same in every language.
          {keptApproved.length > 0
            ? toTranslate.length > 0
              ? ` ${keptApproved.map((code) => findLanguage(languages, code)?.name ?? code).join(", ")} ${keptApproved.length === 1 ? "is" : "are"} approved and kept as is.`
              : " All selected languages are approved, so there is nothing to translate."
            : ""}
        </p>
        {isTranslating ? (
          <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
            <span
              className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-sky-300 border-t-sky-700"
              aria-hidden
            />
            Translating {translatingLabel}…
          </div>
        ) : null}
      </Card>

      {error ? <p className="text-sm text-red-700">{error}</p> : null}

      <div className="space-y-4">
        <Card className="overflow-hidden">
          <div className="border-b border-[var(--hub-border)] bg-slate-50 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                className="flex min-w-0 items-center gap-2 text-left"
                aria-expanded={sourceOpen}
                onClick={() => setSourceOpen((open) => !open)}
              >
                <span className="text-[var(--hub-accent)]" aria-hidden>
                  {sourceOpen ? "▾" : "▸"}
                </span>
                <span>
                  <span className="block text-xs font-semibold tracking-wide text-[var(--hub-accent)] uppercase">
                    Source
                  </span>
                  <span className="mt-0.5 block font-semibold text-slate-900">
                    {sourceLang?.name ?? sourceLanguage}
                  </span>
                </span>
              </button>
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={saveSource}
              >
                Save source
              </Button>
            </div>
          </div>
          <div className="space-y-3 p-4" hidden={!sourceOpen}>
            <Field label="Title" action={copyField("source-title", source.title, "Title")}>
              <input
                className={inputClass}
                value={source.title}
                onChange={(e) =>
                  setSource((s) => ({ ...s, title: e.target.value }))
                }
              />
            </Field>
            <Field
              label="Description"
              action={copyField("source-description", source.summary, "Description")}
            >
              <textarea
                className={textareaClass}
                rows={3}
                value={source.summary}
                onChange={(e) =>
                  setSource((s) => ({ ...s, summary: e.target.value }))
                }
              />
            </Field>
            <Field label="Body" action={copyField("source-body", source.body, "Body")}>
              <HtmlEditor
                ref={sourceBodyRef}
                revision={`source-${article.id}`}
                value={source.body}
                onChange={(html) =>
                  setSource((s) => ({ ...s, body: html }))
                }
                placeholder="Write article body…"
              />
            </Field>
          </div>
        </Card>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        {/* Not overflow-hidden: the language menu must be able to open past a collapsed card. */}
        <Card className="border-[var(--hub-accent)]/20">
          <div
            className={`rounded-t-xl bg-[var(--hub-accent-soft)] px-4 py-3 ${
              editingOpen ? "border-b border-[var(--hub-border)]" : "rounded-b-xl"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="flex items-center gap-2 text-left"
                  aria-expanded={editingOpen}
                  onClick={() => setEditingOpen((open) => !open)}
                >
                  <span className="text-[var(--hub-accent)]" aria-hidden>
                    {editingOpen ? "▾" : "▸"}
                  </span>
                  <span className="text-xs font-semibold tracking-wide text-[var(--hub-accent)] uppercase">
                    Editing
                  </span>
                </button>
                {targetLanguages.length > 0 ? (
                  <FilterSelect
                    ariaLabel="Editing language"
                    value={editingCode}
                    disabled={isTranslating}
                    onChange={(value) => setTargetLang(value)}
                    options={targetLanguages.map((code) => ({
                      value: code,
                      label: findLanguage(languages, code)?.name ?? code,
                    }))}
                    placeholder="Select language"
                    hideEmptyOption
                  />
                ) : (
                  <span className="font-semibold text-slate-900">
                    Choose a language
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {editingCode ? (
                  <Badge tone={statusTone(langStatus)}>{langStatus}</Badge>
                ) : null}
                {editingCode && targetTranslation?.adapted ? (
                  <span title="Machine translation was allowed to reword this language for its tone, so it will not match the source line by line. Check that prices, dates, and offers still match.">
                    <Badge tone="info">Adapted · {toneName(targetTranslation.tone)}</Badge>
                  </span>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  disabled={pending || historyLoading || isTranslating || !editingCode}
                  onClick={() =>
                    showHistory ? setShowHistory(false) : loadHistory()
                  }
                >
                  {showHistory
                    ? "Close history"
                    : historyLoading
                      ? "Loading…"
                      : "History"}
                </Button>
              </div>
            </div>
          </div>
          <div className="space-y-3 p-4" hidden={!editingOpen}>
            {editingCode &&
            targetTranslation?.tone &&
            tones.length > 0 &&
            targetTranslation.tone !== effectiveToneCode(tone, typeRecord) ? (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {`Machine-translated in the ${toneName(targetTranslation.tone)} tone. This article now uses ${
                  effectiveToneCode(tone, typeRecord)
                    ? `the ${toneName(effectiveToneCode(tone, typeRecord))} tone`
                    : "no tone"
                }. Translate it again to apply the new tone.`}
              </p>
            ) : null}
            {!editingCode ? (
              <p className="text-sm text-[var(--hub-muted)]">
                Choose a language above to edit or auto-translate it.
              </p>
            ) : (
            <>
            <Field label="Title" action={copyField("target-title", draft.title, "Title")}>
              <input
                ref={titleRef}
                className={`${inputClass} ${scorePreview?.field === "title" ? "ring-2 ring-amber-400" : ""}`}
                value={draft.title}
                disabled={isTranslating}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, title: e.target.value }))
                }
                spellCheck={false}
                placeholder={`Title in ${targetMeta?.name ?? editingCode}`}
              />
            </Field>
            <Field
              label="Description"
              action={copyField("target-description", draft.summary, "Description")}
            >
              <textarea
                ref={summaryRef}
                className={`${textareaClass} ${scorePreview?.field === "summary" ? "ring-2 ring-amber-400" : ""}`}
                rows={3}
                value={draft.summary}
                disabled={isTranslating}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, summary: e.target.value }))
                }
                spellCheck={false}
                placeholder={`Description in ${targetMeta?.name ?? editingCode}`}
              />
            </Field>
            <Field label="Body" action={copyField("target-body", draft.body, "Body")}>
              <HtmlEditor
                revision={`target-${article.id}-${editingCode}-${bodyEpoch}`}
                highlight={scorePreview?.field === "content" ? scorePreview.text : ""}
                    highlightOccurrence={scorePreview?.field === "content" ? scorePreview.occurrence ?? 0 : 0}
                value={draft.body}
                disabled={isTranslating}
                onChange={(html) => setDraft((d) => ({ ...d, body: html }))}
                placeholder={`Body in ${targetMeta?.name ?? editingCode}`}
              />
            </Field>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {isDirty ? (
                <>
                  <span className="text-xs font-semibold text-amber-800">
                    Unsaved changes
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={pending || isTranslating || !draft.title.trim()}
                    onClick={() =>
                      startTransition(async () => {
                        setError("");
                        try {
                          await persistDraft();
                          router.refresh();
                          if (showHistory) loadHistory();
                        } catch (err) {
                          setError(
                            errorMessage(err, "Save failed")
                          );
                        }
                      })
                    }
                  >
                    Save changes
                  </Button>
                </>
              ) : hasSavedContent ? (
                <span className="text-xs font-medium text-emerald-700">
                  Saved
                </span>
              ) : null}
              {canApprove && langStatus === "APPROVED" && targetTranslation ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={pending || isTranslating}
                  onClick={() => {
                    const reason = prompt(
                      "Revoke approval for this language? The article goes back to Draft.\n\nReason for the editor (optional, posted as a comment):"
                    );
                    if (reason === null) return;
                    startTransition(async () => {
                      setError("");
                      try {
                        await setContentTranslationStatus({
                          contentTranslationId: targetTranslation.id,
                          status: "MANUALLY_MODIFIED",
                          applicationId,
                          contentId: article.id,
                          reason,
                        });
                        router.refresh();
                      } catch (err) {
                        setError(errorMessage(err, "Revoke failed"));
                      }
                    });
                  }}
                >
                  Revoke approval
                </Button>
              ) : canApprove ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={
                    pending ||
                    isTranslating ||
                    !draft.title.trim() ||
                    !actor
                  }
                  onClick={() =>
                    startTransition(async () => {
                      setError("");
                      try {
                        const current = fieldsFromTranslation(targetTranslation);
                        const changed =
                          draft.title !== current.title ||
                          draft.summary !== current.summary ||
                          draft.body !== current.body ||
                          acceptedActionIds.length > 0 ||
                          ignoredActionIds.length > 0;
                        let contentTranslationId = targetTranslation?.id;
                        if (!contentTranslationId || changed) {
                          const saved = await persistDraft();
                          if (!saved) throw new Error("Save the translation before approving it.");
                          contentTranslationId = saved.id;
                        }
                        await setContentTranslationStatus({
                          contentTranslationId,
                          status: "APPROVED",
                          applicationId,
                          contentId: article.id,
                        });
                        router.refresh();
                      } catch (err) {
                        setError(
                          errorMessage(err, "Approve failed")
                        );
                      }
                    })
                  }
                >
                  Approve
                </Button>
              ) : article.status === "DRAFT" ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={pending || isTranslating}
                  onClick={() => {
                    const note = prompt(
                      "Submit this article for review?\n\nNote for the approver (optional, posted as a comment):"
                    );
                    if (note === null) return;
                    startTransition(async () => {
                      setError("");
                      try {
                        if (isDirty) await persistDraft();
                        await submitArticleForReview({
                          contentId: article.id,
                          applicationId,
                          languageCode: editingCode,
                          note,
                        });
                        router.refresh();
                      } catch (err) {
                        setError(errorMessage(err, "Submit failed"));
                      }
                    });
                  }}
                >
                  Submit for review
                </Button>
              ) : (
                <span className="text-xs text-slate-500">
                  Only people who can approve can approve this language.
                </span>
              )}
              {langStatus === "APPROVED" && targetTranslation?.approved_by_name ? (
                <span className="text-xs text-slate-500">
                  by {targetTranslation.approved_by_name}
                </span>
              ) : null}
              {canApprove && !actor ? (
                <span className="text-xs text-slate-500">
                  Joget sign-in required to approve
                </span>
              ) : null}
            </div>
            {showHistory ? (
              <div ref={historyRef} className="border-t border-[var(--hub-border)] pt-3">
                <ArticleVersionPanel
                  versions={versions}
                  draft={draft}
                  loading={historyLoading}
                  error={historyError}
                  pending={pending}
                  onRestore={setDraft}
                  onDelete={(versionId, versionNumber) => {
                    if (
                      !confirm(
                        `Delete version ${versionNumber}? This cannot be undone.`
                      )
                    ) {
                      return;
                    }
                    startTransition(async () => {
                      setHistoryError("");
                      try {
                        await deleteContentTranslationVersion({
                          versionId,
                          applicationId,
                          contentId: article.id,
                        });
                        setVersions((prev) =>
                          prev.filter((item) => item.id !== versionId)
                        );
                      } catch (err) {
                        setHistoryError(
                          errorMessage(err, "Failed to delete version")
                        );
                      }
                    });
                  }}
                />
              </div>
            ) : null}
            </>
            )}
          </div>
        </Card>
        {editingCode ? (
          <TranslationQualityPanel
            variant="rail"
            applicationId={applicationId}
            contentId={article.id}
            languageCode={editingCode}
            languageName={targetMeta?.name ?? editingCode}
            sourceLanguage={sourceLanguage}
            source={source}
            draft={draft}
            savedAt={targetTranslation?.updated_at ?? ""}
            canReview
            unsaved={isDirty}
            approved={langStatus === "APPROVED"}
            acceptedActionIds={[...acceptedActionIds, ...localHandledIds]}
            ignoredActionIds={ignoredActionIds}
            onLatestRunId={setQualityRunId}
            onAccept={acceptQualityAction}
            onIgnore={ignoreQualityAction}
            onPreview={setScorePreview}
            onShow={showScorePreview}
          />
        ) : null}
        </div>
      </div>

      <ArticleComments
        applicationId={applicationId}
        contentId={article.id}
        comments={comments}
        languages={commentLanguages}
        activeLanguage={editingCode || sourceLanguage}
        actor={actor}
        loadError={commentsError}
      />
    </div>
  );
}
