import type { ProgramCode } from "@prisma/client";

export type LocatorStrategy =
  | { strategy: "label"; value: string }
  | { strategy: "ariaLabel"; value: string }
  | { strategy: "placeholder"; value: string }
  | { strategy: "role"; role: string; name: string }
  | { strategy: "text"; value: string }
  | { strategy: "css"; value: string };

export interface PreconditionStep {
  id: string;
  description: string;
  locators: LocatorStrategy[];
  optional?: boolean;
  timeoutMs?: number;
}

export type BatchActionType = "click" | "fill" | "pickDateByLabel" | "wait";

export interface BatchStep {
  id: string;
  action: BatchActionType;
  description: string;
  value?: string;
  locators: LocatorStrategy[];
  nextMonthLocators?: LocatorStrategy[];
  reopenLocators?: LocatorStrategy[];
  optional?: boolean;
  waitAfterMs?: number;
  timeoutMs?: number;
}

export interface NetworkInterceptorRule {
  name: string;
  urlIncludes: string[];
  methods: string[];
}

export interface PlaybookGuards {
  authUrlIncludes?: string[];
  expiredTextIncludes?: string[];
  errorTextIncludes?: string[];
  antiBotTextIncludes?: string[];
}

export interface SitePlaybook {
  program: ProgramCode;
  version: number;
  baseUrl: string;
  directSearchUrlTemplate?: string;
  promosUrl?: string;
  resultsUrl?: string;
  requiresAuth: boolean;
  supportsDirectUrl: boolean;
  opensResultsInPopup?: boolean;
  usesShadowDom?: boolean;
  preconditions: PreconditionStep[];
  batchSteps: BatchStep[];
  networkInterceptors: NetworkInterceptorRule[];
  guards: PlaybookGuards;
}

export interface DomCandidateElement {
  tag: string;
  role?: string;
  ariaLabel?: string;
  placeholder?: string;
  text?: string;
  id?: string;
  name?: string;
}
