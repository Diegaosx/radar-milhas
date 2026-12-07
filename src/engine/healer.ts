import type {
  BatchStep,
  DomCandidateElement,
  LocatorStrategy,
} from "./playbook-types.js";

const STOP_WORDS = new Set([
  "para",
  "com",
  "por",
  "que",
  "uma",
  "uns",
  "umas",
  "dos",
  "das",
  "nos",
  "nas",
  "nao",
  "sem",
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "btn",
  "css",
  "has",
  "text",
  "aria",
  "label",
  "role",
  "button",
  "slide",
  "banner",
]);

function normalizeTokens(input: string): string[] {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

/**
 * Scores candidate DOM elements against a failed step's description, existing locators,
 * and expected action type, returning a new semantic locator if confidence is high.
 */
export function findHealedLocator(
  step: BatchStep,
  candidates: DomCandidateElement[],
): LocatorStrategy | null {
  // Date-picker steps use templated YYYY-MM-DD cell locators; static candidate text matches inputs like "Data de ida".
  if (step.action === "pickDateByLabel") {
    return null;
  }

  const hintTexts: string[] = [step.description, step.id];
  for (const loc of step.locators) {
    if ("value" in loc) hintTexts.push(loc.value);
    if ("name" in loc) hintTexts.push(loc.name);
  }
  const targetTokens = new Set(hintTexts.flatMap(normalizeTokens));
  if (targetTokens.size === 0) return null;

  let bestScore = 0;
  let bestCandidate: DomCandidateElement | null = null;

  for (const el of candidates) {
    if (step.action === "fill" && el.tag !== "input" && el.tag !== "textarea") {
      continue;
    }

    const elText = [el.ariaLabel, el.placeholder, el.text, el.name, el.id]
      .filter(Boolean)
      .join(" ");
    const elTokens = normalizeTokens(elText);
    if (elTokens.length === 0) continue;

    let overlap = 0;
    for (const tok of elTokens) {
      if (targetTokens.has(tok)) overlap += 1;
    }

    // Bonus for semantic attributes that survive CSS refactors
    if (el.ariaLabel && overlap > 0) overlap += 1.5;
    if (el.placeholder && step.action === "fill" && overlap > 0) overlap += 1.2;
    if ((el.tag === "button" || el.role === "button") && step.action === "click") {
      overlap += 0.5;
    }

    if (overlap > bestScore) {
      bestScore = overlap;
      bestCandidate = el;
    }
  }

  if (!bestCandidate || bestScore < 1.8) {
    return null;
  }

  if (bestCandidate.ariaLabel) {
    return { strategy: "ariaLabel", value: bestCandidate.ariaLabel };
  }
  if (bestCandidate.placeholder) {
    return { strategy: "placeholder", value: bestCandidate.placeholder };
  }
  if (bestCandidate.id) {
    return { strategy: "css", value: `#${bestCandidate.id}` };
  }
  if (bestCandidate.text && bestCandidate.text.trim().length > 0) {
    return { strategy: "text", value: bestCandidate.text.trim().slice(0, 60) };
  }
  return null;
}

function isSameLocatorStrategy(a: LocatorStrategy, b: LocatorStrategy): boolean {
  if (a.strategy !== b.strategy) return false;
  if (a.strategy === "role" && b.strategy === "role") {
    return a.role === b.role && a.name === b.name;
  }
  return "value" in a && "value" in b && a.value === b.value;
}

export function applyHealedLocatorToStep(
  step: BatchStep,
  healed: LocatorStrategy,
): BatchStep {
  const alreadyPresent = step.locators.some((loc) => isSameLocatorStrategy(loc, healed));
  if (alreadyPresent) return step;
  return {
    ...step,
    locators: [healed, ...step.locators],
  };
}
