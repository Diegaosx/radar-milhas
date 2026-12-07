import { describe, expect, it } from "vitest";
import { applyHealedLocatorToStep, findHealedLocator } from "../src/engine/healer.js";
import type { BatchStep, DomCandidateElement } from "../src/engine/playbook-types.js";

describe("playbook self-healing", () => {
  it("discovers an updated semantic ariaLabel locator when layout drifts", () => {
    const step: BatchStep = {
      id: "fill-origin",
      action: "fill",
      description: "Preencher aeroporto de origem",
      value: "GRU",
      locators: [{ strategy: "ariaLabel", value: "Origem antigo" }],
    };

    const candidates: DomCandidateElement[] = [
      { tag: "button", text: "Buscar voos", ariaLabel: "Procurar passagens" },
      { tag: "input", role: "combobox", ariaLabel: "Aeroporto de origem", placeholder: "Origem" },
      { tag: "input", role: "combobox", ariaLabel: "Aeroporto de destino", placeholder: "Destino" },
    ];

    const healed = findHealedLocator(step, candidates);
    expect(healed).toEqual({ strategy: "ariaLabel", value: "Aeroporto de origem" });

    const patched = applyHealedLocatorToStep(step, healed!);
    expect(patched.locators[0]).toEqual({ strategy: "ariaLabel", value: "Aeroporto de origem" });
    expect(patched.locators).toHaveLength(2);
  });

  it("does not duplicate an existing locator when object key order differs", () => {
    const step: BatchStep = {
      id: "fill-origin",
      action: "fill",
      description: "Preencher aeroporto de origem",
      value: "GRU",
      locators: [{ value: "Origem", strategy: "ariaLabel" }],
    };

    const patched = applyHealedLocatorToStep(step, { strategy: "ariaLabel", value: "Origem" });
    expect(patched.locators).toHaveLength(1);
  });

  it("does not heal pickDateByLabel steps with date input labels", () => {
    const step: BatchStep = {
      id: "pick-outbound-date",
      action: "pickDateByLabel",
      description: "Selecionar dia de ida usando data-testid calendar-day-YYYY-MM-DD",
      value: "{{outboundDate}}",
      locators: [{ strategy: "css", value: "[data-testid='calendar-day-{{outboundDate}}']" }],
    };

    const candidates: DomCandidateElement[] = [
      { tag: "input", ariaLabel: "Data de ida", id: "startDateId_3", text: "" },
      { tag: "button", role: "gridcell", text: "28" },
    ];

    expect(findHealedLocator(step, candidates)).toBeNull();
  });
});
