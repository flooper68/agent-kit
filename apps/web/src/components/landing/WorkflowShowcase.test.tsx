import { Machines, ProductTour } from './ProductTour';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { VideoMaker } from './VideoMaker';
import { TraceExplorer } from './TraceExplorer';
import scenarios from './scenarios.json';

afterEach(cleanup);

describe('workflow previews', () => {
  it('gives each film a stable ID, five chapters and three live checks', () => {
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(scenarios.length);
    for (const s of scenarios) {
      expect(s.steps).toHaveLength(5);
      expect(
        s.steps.every((step) => step.length === 4 && step.every(Boolean))
      ).toBe(true);
      expect(s.checks).toHaveLength(3);
    }
  });
  it('distinguishes GPU readiness from a successful CPU render', () => {
    render(<VideoMaker />);
    const choose = (name: string) =>
      fireEvent.click(screen.getByRole('button', { name }));
    choose('CPU only');
    expect(screen.getByText('Block placement')).toBeVisible();
    choose('Offline');
    expect(screen.getByText('Wait for the controller')).toBeVisible();
    choose('GPU ready');
    expect(screen.getByText('Resume on Office PC')).toBeVisible();
  });
  it('keeps the retry visible and marks the outcome unknown when evidence is lost', () => {
    render(<TraceExplorer />);
    expect(screen.getByText('Matched · 4 of 4 decisions')).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: 'Simulate missing receipt' })
    );
    expect(screen.getByText('Incomplete · 3 of 4 decisions')).toBeVisible();
    expect(screen.getByText('Receipt missing')).toBeVisible();
    expect(
      screen.getByRole('button', { name: /HTTP attempt 2.*Unknown/ })
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Restore receipt' }));
    expect(screen.getByText('Matched · 4 of 4 decisions')).toBeVisible();
  });
});

describe('product website', () => {
  it('keeps sample replies on the thread they belong to', () => {
    render(<ProductTour />);
    fireEvent.click(screen.getByText('Request a tablet check'));
    expect(screen.getByText(/The tablet run passed/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Reviewer/ }));
    expect(screen.queryByText(/The tablet run passed/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Developer/ }));
    expect(screen.getByText('Reply received')).toBeVisible();
  });
  it('links each rendered machine to its own scenario', () => {
    const chosen: string[] = [];
    render(<Machines onSelect={(id) => chosen.push(id)} />);
    for (const text of ['Local workstation', 'Cloud sandbox', 'Office GPU'])
      fireEvent.click(screen.getByText(text));
    expect(chosen).toEqual(['threads', 'development', 'marketing']);
  });
});
