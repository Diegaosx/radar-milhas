import type { CabinClass, LegDirection, ProgramCode } from "@prisma/client";

export interface FareCandidate {
  program: ProgramCode;
  airline: string;
  cabin: CabinClass;
  direction: LegDirection;
  travelDate: string; // YYYY-MM-DD
  miles: number;
  taxesBrl?: number | null;
  stops?: number | null;
  seatsAvailable?: number | null;
  flightCode?: string | null;
  sourceMode: string;
  rawPayload?: unknown;
}

export interface ScanRequest {
  routeId: string;
  originIata: string;
  originCity: string;
  destinationIata: string;
  destinationCity: string;
  cabin: CabinClass;
  outboundDate: string; // YYYY-MM-DD
  inboundDate: string; // YYYY-MM-DD
  adults?: number;
  children?: number;
  infants?: number;
}

export type AdapterErrorKind =
  | "AUTH_REQUIRED"
  | "ANTI_BOT_GATE"
  | "SELECTOR_DRIFT"
  | "TRANSIENT_TIMEOUT";

export class ScraperAdapterError extends Error {
  constructor(
    public readonly kind: AdapterErrorKind,
    public readonly program: ProgramCode,
    public readonly stepId: string,
    message: string,
    public readonly details?: {
      pageUrl?: string;
      domSnapshot?: string;
      screenshotPath?: string;
      healed?: boolean;
    },
  ) {
    super(message);
    this.name = "ScraperAdapterError";
  }
}

export interface ScanResult {
  program: ProgramCode;
  candidates: FareCandidate[];
  healedPlaybook: boolean;
  durationMs: number;
}
