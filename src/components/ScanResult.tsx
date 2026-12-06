import { AlertTriangle, Leaf } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useLocale } from '@/i18n/LocaleProvider';
import type { MessageKey } from '@/i18n/catalog';
import { AI_CONFIDENCE_THRESHOLD, type AiScanResult } from '@/services/types';

/**
 * One place that renders a scan answer — the structured diagnosis — so the
 * Scan tab and any later caller cannot disagree about what a result means.
 *
 * The rules it enforces, because the screen is where honesty is visible:
 *  · below the confidence threshold, or when the gate refused, the farmer is
 *    told the photo could not be read and is offered a retake — never a
 *    confident-sounding diagnosis the model did not earn;
 *  · every field is rendered only when the server sent it. A missing severity
 *    or treatment stays missing; the UI never fills it in from a guess;
 *  · treatment and prevention text come from the result (knowledge-backed on
 *    the server), never from a string written beside the component.
 */
export function ScanResult({
  result,
  onRetake,
}: {
  result: AiScanResult;
  onRetake: () => void;
}) {
  const { t } = useLocale();

  const certain =
    result.gate === 'agriculture' &&
    result.diagnosis !== null &&
    result.confidence >= AI_CONFIDENCE_THRESHOLD;

  if (!certain) {
    const offDomain = result.gate === 'off_domain';
    return (
      <Bubble>
        <span className="inline-flex items-center gap-1.5 text-label font-medium text-amber-700 dark:text-amber-200">
          <AlertTriangle className="size-4" aria-hidden />
          {t(offDomain ? 'scan.offDomain.title' : 'scan.unclear.title')}
        </span>
        <p className="mt-2 text-body-sm leading-relaxed">
          {t(offDomain ? 'scan.offDomain.body' : 'scan.unclear.body')}
        </p>
        {result.uncertaintyKey ? (
          <p className="mt-2 text-caption leading-relaxed text-muted-foreground">
            {t(result.uncertaintyKey)}
          </p>
        ) : null}
        {result.escalate ? (
          <p className="mt-2 text-body-sm leading-relaxed">{t('scan.escalate.body')}</p>
        ) : null}
        <Button className="mt-3 h-11 w-full rounded-md" onClick={onRetake}>
          {t('scan.unclear.retake')}
        </Button>
      </Bubble>
    );
  }

  const categoryKey: MessageKey | null =
    result.category === 'disease'
      ? 'scan.result.category.disease'
      : result.category === 'pest'
        ? 'scan.result.category.pest'
        : result.category === 'nutrient'
          ? 'scan.result.category.nutrient'
          : result.category === 'other'
            ? 'scan.result.category.other'
            : null;
  const severityKey: MessageKey | null =
    result.severity === 'low'
      ? 'scan.result.severity.low'
      : result.severity === 'moderate'
        ? 'scan.result.severity.moderate'
        : result.severity === 'severe'
          ? 'scan.result.severity.severe'
          : null;

  return (
    <>
      <Bubble>
        <p className="text-overline text-muted-foreground uppercase">
          {t('scan.confidence.title')}
        </p>
        <span className="mt-1.5 inline-flex items-center rounded-sm bg-red-50 px-2.5 py-1 text-label font-medium text-red-700 dark:bg-red-500/20 dark:text-red-100">
          {t('scan.confidence.likely')} ·{' '}
          {t('scan.result.confidence', { percent: result.confidence })}
        </span>
        <dl className="mt-3 space-y-2 text-body-sm leading-relaxed">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t('scan.result.crop')}</dt>
            <dd className="text-end font-medium">
              {result.crop?.name ?? t('scan.result.cropUnknown')}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t('scan.result.disease')}</dt>
            <dd className="text-end font-medium">{result.diagnosis}</dd>
          </div>
          {categoryKey ? (
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t('scan.result.category')}</dt>
              <dd className="text-end font-medium">{t(categoryKey)}</dd>
            </div>
          ) : null}
          {severityKey ? (
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t('scan.result.severity')}</dt>
              <dd className="text-end font-medium">{t(severityKey)}</dd>
            </div>
          ) : null}
        </dl>
        {result.uncertaintyKey ? (
          <p className="mt-2 text-caption leading-relaxed text-muted-foreground">
            {t(result.uncertaintyKey)}
          </p>
        ) : null}
      </Bubble>

      {result.symptoms && result.symptoms.length > 0 ? (
        <Bubble>
          <SectionTitle>{t('scan.result.symptoms')}</SectionTitle>
          <List items={result.symptoms} />
        </Bubble>
      ) : null}

      {result.causes && result.causes.length > 0 ? (
        <Bubble>
          <SectionTitle>{t('scan.result.causes')}</SectionTitle>
          <List items={result.causes} />
        </Bubble>
      ) : null}

      {result.treatment ? (
        <Bubble>
          <SectionTitle>{t('scan.result.treatment')}</SectionTitle>
          <p className="mt-1.5 text-body-sm leading-relaxed">{result.treatment}</p>
        </Bubble>
      ) : (
        <Bubble>
          <p className="text-body-sm leading-relaxed text-muted-foreground">
            {t('scan.result.noTreatment')}
          </p>
        </Bubble>
      )}

      {result.prevention && result.prevention.length > 0 ? (
        <Bubble>
          <SectionTitle>{t('scan.result.prevention')}</SectionTitle>
          <List items={result.prevention} />
        </Bubble>
      ) : null}

      {result.observations && result.observations.length > 0 ? (
        <Bubble>
          <SectionTitle>{t('scan.result.observations')}</SectionTitle>
          <List items={result.observations} />
        </Bubble>
      ) : null}

      {result.citations.length > 0 ? (
        <Bubble>
          <SectionTitle>{t('scan.sources.title')}</SectionTitle>
          <ul className="mt-1.5 space-y-1">
            {result.citations.map((citation, index) => (
              <li key={`${citation.label}-${index}`} className="text-caption leading-relaxed text-muted-foreground">
                {citation.label}
                {citation.source ? ` · ${citation.source}` : ''}
              </li>
            ))}
          </ul>
        </Bubble>
      ) : null}
    </>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <p className="text-overline text-muted-foreground uppercase">{children}</p>;
}

function List({ items }: { items: string[] }) {
  return (
    <ul className="mt-1.5 list-disc space-y-1 ps-4 text-body-sm leading-relaxed">
      {items.map((item, index) => (
        <li key={`${index}-${item}`}>{item}</li>
      ))}
    </ul>
  );
}

/** An incoming message row, matching the Scan screen's conversation layout. */
function Bubble({
  children,
  className = 'bg-muted',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="flex gap-2">
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-inverted">
        <Leaf className="size-3.5 text-brand" aria-hidden />
      </span>
      <div className={`max-w-[85%] rounded-lg rounded-ss-sm px-3.5 py-3.5 ${className}`}>
        {children}
      </div>
    </div>
  );
}
