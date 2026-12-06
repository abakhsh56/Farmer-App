import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ScanResult } from '@/components/ScanResult';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import type { AiScanResult } from '@/services/types';

/**
 * The result screen must render what the server actually sent — and nothing
 * it did not. These tests lock the two rules that matter most to a farmer:
 * a confident diagnosis shows its full structure, and an uncertain one shows
 * a retake instead of treatment.
 */
const fullResult: AiScanResult = {
  gate: 'agriculture',
  diagnosis: 'Pink bollworm (گلابی سنڈی)',
  confidence: 78,
  uncertaintyKey: null,
  crop: { code: 'cotton', name: 'Cotton' },
  category: 'pest',
  severity: 'moderate',
  symptoms: ['Pink larvae inside the bolls', 'Bolls opening early'],
  causes: ['Pink bollworm moths laying eggs on young bolls'],
  treatment: 'Spray a suitable pesticide within 2–3 days.',
  prevention: ['Remove and bury fallen bolls'],
  observations: ['Check neighbouring plants for the same damage.'],
  citations: [{ kind: 'knowledge', label: 'cotton-pink-bollworm', version: 3 }],
  escalate: false,
};

const uncertainResult: AiScanResult = {
  gate: 'agriculture',
  diagnosis: 'Leaf spot',
  confidence: 40,
  uncertaintyKey: 'scan.uncertainty',
  citations: [],
  escalate: true,
};

const offDomainResult: AiScanResult = {
  gate: 'off_domain',
  diagnosis: null,
  confidence: 0,
  uncertaintyKey: null,
  citations: [],
  escalate: false,
};

function renderResult(result: AiScanResult, onRetake = vi.fn()) {
  const utils = render(
    <LocaleProvider>
      <ScanResult result={result} onRetake={onRetake} />
    </LocaleProvider>,
  );
  return { ...utils, onRetake };
}

describe('ScanResult', () => {
  it('renders the full structured diagnosis from the server result', () => {
    renderResult(fullResult);

    expect(screen.getByText('Pink bollworm (گلابی سنڈی)')).toBeInTheDocument();
    expect(screen.getByText('Cotton')).toBeInTheDocument();
    expect(screen.getByText('Pest')).toBeInTheDocument();
    expect(screen.getByText('Moderate')).toBeInTheDocument();
    expect(screen.getByText(/78% sure/)).toBeInTheDocument();
    expect(screen.getByText('Pink larvae inside the bolls')).toBeInTheDocument();
    expect(screen.getByText('Pink bollworm moths laying eggs on young bolls')).toBeInTheDocument();
    expect(screen.getByText('Spray a suitable pesticide within 2–3 days.')).toBeInTheDocument();
    expect(screen.getByText('Remove and bury fallen bolls')).toBeInTheDocument();
    expect(screen.getByText('Check neighbouring plants for the same damage.')).toBeInTheDocument();
    expect(screen.getByText('cotton-pink-bollworm')).toBeInTheDocument();
  });

  it('shows the unclear state, not treatment, below the confidence threshold', async () => {
    const user = userEvent.setup();
    const { onRetake } = renderResult(uncertainResult);

    expect(screen.getByText('The photo is not clear enough')).toBeInTheDocument();
    expect(screen.queryByText('Spray a suitable pesticide within 2–3 days.')).not.toBeInTheDocument();

    const retake = screen.getByRole('button', { name: 'Take a new photo' });
    await user.click(retake);
    expect(onRetake).toHaveBeenCalledTimes(1);
  });

  it('shows the off-domain state for a non-farming photo', () => {
    renderResult(offDomainResult);

    expect(screen.getByText('I can only help with farming')).toBeInTheDocument();
    expect(screen.queryByText('Take a new photo')).toBeInTheDocument();
  });

  it('renders the no-treatment line when the server sent no treatment', () => {
    renderResult({ ...fullResult, treatment: null });

    expect(
      screen.getByText(/No treatment is recommended from this photo/),
    ).toBeInTheDocument();
  });

  it('omits sections the server did not send', () => {
    renderResult({
      gate: 'agriculture',
      diagnosis: 'Leaf spot',
      confidence: 80,
      uncertaintyKey: null,
      citations: [],
      escalate: false,
    });

    expect(screen.queryByText('What is visible')).not.toBeInTheDocument();
    expect(screen.queryByText('Possible causes')).not.toBeInTheDocument();
    expect(screen.queryByText('Prevention')).not.toBeInTheDocument();
    expect(screen.getByText('Leaf spot')).toBeInTheDocument();
  });
});
