import "dotenv/config";
import type { BrazilRegion, CabinClass, ProgramCode } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { loadPlaybook, savePlaybook } from "../engine/playbook-store.js";

const DEFAULT_PROGRAMS: Array<{
  program: ProgramCode;
  displayName: string;
  airlineName: string;
  milheiroBrl: number;
  requiresAuth: boolean;
}> = [
  {
    program: "SMILES",
    displayName: "Smiles",
    airlineName: "GOL",
    milheiroBrl: 18.0,
    requiresAuth: false,
  },
  {
    program: "LATAM_PASS",
    displayName: "LATAM Pass",
    airlineName: "LATAM",
    milheiroBrl: 29.5,
    requiresAuth: true,
  },
  {
    program: "TUDOAZUL",
    displayName: "TudoAzul",
    airlineName: "Azul",
    milheiroBrl: 16.5,
    requiresAuth: false,
  },
];

export interface StarterRouteSeed {
  originIata: string;
  originCity: string;
  destinationIata: string;
  destinationCity: string;
  destinationCountryFlag: string;
  region: BrazilRegion;
  cabin: CabinClass;
  priority: number;
  scanIntervalHours: number;
  maxTargetOutboundMiles?: number;
  maxTargetInboundMiles?: number;
}

interface AirportMeta {
  city: string;
  region: BrazilRegion;
  baseMaxMiles: number;
}

const AIRPORTS: Record<string, AirportMeta> = {
  // Sudeste & interior SP
  GRU: { city: "São Paulo", region: "SUDESTE", baseMaxMiles: 16000 },
  CGH: { city: "São Paulo", region: "SUDESTE", baseMaxMiles: 15000 },
  VCP: { city: "Campinas", region: "SUDESTE", baseMaxMiles: 15000 },
  RAO: { city: "Ribeirão Preto", region: "SUDESTE", baseMaxMiles: 12000 },
  SJP: { city: "São José do Rio Preto", region: "SUDESTE", baseMaxMiles: 13000 },
  PPB: { city: "Presidente Prudente", region: "SUDESTE", baseMaxMiles: 14000 },
  JTC: { city: "Bauru", region: "SUDESTE", baseMaxMiles: 13000 },
  ARU: { city: "Araçatuba", region: "SUDESTE", baseMaxMiles: 14000 },
  MII: { city: "Marília", region: "SUDESTE", baseMaxMiles: 13000 },
  GIG: { city: "Rio de Janeiro", region: "SUDESTE", baseMaxMiles: 14000 },
  SDU: { city: "Rio de Janeiro", region: "SUDESTE", baseMaxMiles: 14000 },
  CNF: { city: "Belo Horizonte", region: "SUDESTE", baseMaxMiles: 14000 },
  VIX: { city: "Vitória", region: "SUDESTE", baseMaxMiles: 15000 },
  // Centro-Oeste
  BSB: { city: "Brasília", region: "CENTRO_OESTE", baseMaxMiles: 16000 },
  GYN: { city: "Goiânia", region: "CENTRO_OESTE", baseMaxMiles: 16000 },
  CGB: { city: "Cuiabá", region: "CENTRO_OESTE", baseMaxMiles: 20000 },
  CGR: { city: "Campo Grande", region: "CENTRO_OESTE", baseMaxMiles: 18000 },
  // Sul
  CWB: { city: "Curitiba", region: "SUL", baseMaxMiles: 14000 },
  FLN: { city: "Florianópolis", region: "SUL", baseMaxMiles: 16000 },
  POA: { city: "Porto Alegre", region: "SUL", baseMaxMiles: 18000 },
  IGU: { city: "Foz do Iguaçu", region: "SUL", baseMaxMiles: 22000 },
  // Nordeste
  SSA: { city: "Salvador", region: "NORDESTE", baseMaxMiles: 25000 },
  REC: { city: "Recife", region: "NORDESTE", baseMaxMiles: 25000 },
  FOR: { city: "Fortaleza", region: "NORDESTE", baseMaxMiles: 25000 },
  MCZ: { city: "Maceió", region: "NORDESTE", baseMaxMiles: 24000 },
  NAT: { city: "Natal", region: "NORDESTE", baseMaxMiles: 25000 },
  JPA: { city: "João Pessoa", region: "NORDESTE", baseMaxMiles: 25000 },
  AJU: { city: "Aracaju", region: "NORDESTE", baseMaxMiles: 25000 },
  SLZ: { city: "São Luís", region: "NORDESTE", baseMaxMiles: 26000 },
  THE: { city: "Teresina", region: "NORDESTE", baseMaxMiles: 26000 },
  // Norte
  MAO: { city: "Manaus", region: "NORTE", baseMaxMiles: 28000 },
  BEL: { city: "Belém", region: "NORTE", baseMaxMiles: 26000 },
  PMW: { city: "Palmas", region: "NORTE", baseMaxMiles: 22000 },
  PVH: { city: "Porto Velho", region: "NORTE", baseMaxMiles: 28000 },
  RBR: { city: "Rio Branco", region: "NORTE", baseMaxMiles: 30000 },
  MCP: { city: "Macapá", region: "NORTE", baseMaxMiles: 29000 },
  BVB: { city: "Boa Vista", region: "NORTE", baseMaxMiles: 30000 },
};

const HUB_CONNECTIONS: Record<
  string,
  { priority1?: string[]; priority2?: string[]; priority3?: string[] }
> = {
  GRU: {
    priority1: [
      "SSA", "REC", "FOR", "NAT", "MCZ", "MAO", "FLN", "CWB", "POA", "BSB",
      "GIG", "CNF", "RAO", "SJP", "PPB",
    ],
    priority2: [
      "BEL", "PMW", "PVH", "AJU", "JPA", "SLZ", "THE", "IGU", "GYN", "CGB",
      "CGR", "VIX", "SDU", "JTC", "ARU",
    ],
    priority3: ["RBR", "MCP", "BVB"],
  },
  CGH: {
    priority1: ["SDU", "CNF", "BSB", "CWB", "POA", "FLN"],
    priority2: ["GIG", "VIX", "GYN", "SSA", "REC", "FOR", "CGR", "CGB", "RAO", "SJP"],
    priority3: ["IGU", "MCZ", "NAT"],
  },
  VCP: {
    priority1: ["CNF", "CWB", "POA", "FLN", "BSB", "REC", "SSA", "FOR"],
    priority2: [
      "SDU", "GIG", "VIX", "GYN", "CGB", "CGR", "MCZ", "NAT", "JPA", "AJU",
      "SLZ", "THE", "MAO", "BEL", "PMW", "RAO", "SJP", "PPB", "JTC", "ARU", "MII",
    ],
    priority3: ["IGU", "PVH"],
  },
  GIG: {
    priority1: ["GRU", "BSB", "CNF", "SSA", "REC", "FOR", "FLN", "POA", "CWB", "IGU"],
    priority2: ["VCP", "CGH", "VIX", "GYN", "CGB", "CGR", "MCZ", "NAT", "JPA", "AJU", "SLZ", "MAO", "BEL"],
    priority3: ["THE", "PMW"],
  },
  SDU: {
    priority1: ["CGH", "CNF", "BSB", "VIX", "CWB", "POA"],
    priority2: ["GRU", "VCP", "FLN", "GYN", "SSA", "REC", "FOR"],
  },
  CNF: {
    priority1: ["GRU", "CGH", "SDU", "GIG", "BSB", "SSA", "REC", "FOR"],
    priority2: ["VCP", "VIX", "CWB", "FLN", "POA", "IGU", "GYN", "CGB", "CGR", "MCZ", "NAT", "JPA", "AJU", "SLZ", "MAO", "BEL", "PMW"],
    priority3: ["THE"],
  },
  VIX: {
    priority1: ["GRU", "CGH", "SDU", "CNF", "BSB"],
    priority2: ["VCP", "GIG", "SSA", "REC", "FOR", "CWB", "FLN", "POA", "GYN"],
  },
  BSB: {
    priority1: ["GRU", "CGH", "GIG", "SDU", "CNF", "SSA", "REC", "FOR", "MAO", "BEL"],
    priority2: ["VCP", "VIX", "GYN", "CGB", "CGR", "CWB", "FLN", "POA", "MCZ", "NAT", "JPA", "AJU", "SLZ", "THE", "PMW", "PVH"],
    priority3: ["IGU", "RBR", "MCP", "BVB"],
  },
  GYN: {
    priority1: ["GRU", "CGH", "BSB", "CNF"],
    priority2: ["VCP", "GIG", "SDU", "CGB", "CWB", "FLN", "POA", "SSA", "REC", "FOR", "MCZ", "NAT", "MAO", "BEL", "PMW"],
  },
  CGB: {
    priority2: ["GRU", "CGH", "VCP", "GIG", "CNF", "BSB", "GYN", "CGR", "CWB", "POA", "PVH", "SSA", "REC"],
  },
  CGR: {
    priority2: ["GRU", "CGH", "VCP", "GIG", "CNF", "BSB", "CWB", "POA", "SSA", "REC"],
  },
  CWB: {
    priority1: ["GRU", "CGH", "VCP", "GIG", "SDU", "BSB", "POA", "FLN"],
    priority2: ["CNF", "VIX", "IGU", "GYN", "CGB", "CGR", "SSA", "REC", "FOR", "MCZ", "NAT", "MAO"],
  },
  FLN: {
    priority1: ["GRU", "CGH", "VCP", "GIG", "BSB", "CWB", "POA"],
    priority2: ["SDU", "CNF", "SSA", "REC", "FOR", "GYN"],
  },
  POA: {
    priority1: ["GRU", "CGH", "VCP", "GIG", "SDU", "BSB", "CWB", "FLN"],
    priority2: ["CNF", "VIX", "SSA", "REC", "FOR", "MCZ", "NAT", "MAO"],
  },
  SSA: {
    priority1: ["GRU", "CGH", "GIG", "CNF", "BSB", "REC", "FOR"],
    priority2: ["VCP", "SDU", "VIX", "CWB", "FLN", "POA", "MCZ", "NAT", "JPA", "AJU", "SLZ", "THE", "MAO", "BEL"],
  },
  REC: {
    priority1: ["GRU", "CGH", "VCP", "GIG", "CNF", "BSB", "SSA", "FOR"],
    priority2: ["SDU", "VIX", "CWB", "POA", "FLN", "MCZ", "NAT", "JPA", "AJU", "SLZ", "THE", "MAO", "BEL", "PMW"],
  },
  FOR: {
    priority1: ["GRU", "VCP", "GIG", "CNF", "BSB", "SSA", "REC"],
    priority2: ["CGH", "MCZ", "NAT", "JPA", "SLZ", "THE", "MAO", "BEL", "CWB", "POA"],
  },
  NAT: {
    priority2: ["GRU", "VCP", "GIG", "CNF", "BSB", "SSA", "REC", "FOR"],
  },
  MCZ: {
    priority2: ["GRU", "VCP", "GIG", "CNF", "BSB", "SSA", "REC", "FOR"],
  },
  MAO: {
    priority1: ["GRU", "BSB", "BEL"],
    priority2: ["VCP", "GIG", "CNF", "SSA", "REC", "FOR", "PVH", "RBR", "BVB", "MCP", "CWB", "POA"],
  },
  BEL: {
    priority1: ["GRU", "BSB", "MAO"],
    priority2: ["VCP", "GIG", "CNF", "SSA", "REC", "FOR", "SLZ", "MCP", "PMW"],
  },
};

function buildNationalMultiHubRoutes(): StarterRouteSeed[] {
  const routes: StarterRouteSeed[] = [];
  const seen = new Set<string>();

  for (const [originIata, bands] of Object.entries(HUB_CONNECTIONS)) {
    const orig = AIRPORTS[originIata];
    if (!orig) continue;

    const addBand = (dests: string[] | undefined, priority: number) => {
      if (!dests) return;
      for (const destinationIata of dests) {
        if (originIata === destinationIata) continue;
        const dest = AIRPORTS[destinationIata];
        if (!dest || orig.city === dest.city) continue;

        const key = `${originIata}->${destinationIata}:ECONOMICA`;
        if (seen.has(key)) continue;
        seen.add(key);

        const maxMiles = Math.max(orig.baseMaxMiles, dest.baseMaxMiles);
        routes.push({
          originIata,
          originCity: orig.city,
          destinationIata,
          destinationCity: dest.city,
          destinationCountryFlag: "🇧🇷",
          region: dest.region,
          cabin: "ECONOMICA",
          priority,
          scanIntervalHours: priority === 1 ? 4 : priority === 2 ? 6 : 12,
          maxTargetOutboundMiles: maxMiles,
          maxTargetInboundMiles: maxMiles,
        });
      }
    };

    addBand(bands.priority1, 1);
    addBand(bands.priority2, 2);
    addBand(bands.priority3, 3);
  }

  return routes;
}

export const STARTER_ROUTES: StarterRouteSeed[] = [
  ...buildNationalMultiHubRoutes(),
  // Internacional (exemplos de referência pré-existentes)
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "MCO",
    destinationCity: "Orlando",
    destinationCountryFlag: "🇺🇸",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 42000,
    maxTargetInboundMiles: 42000,
  },
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "MEX",
    destinationCity: "Cidade do México",
    destinationCountryFlag: "🇲🇽",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 2,
    scanIntervalHours: 6,
    maxTargetOutboundMiles: 46000,
    maxTargetInboundMiles: 46000,
  },
  {
    originIata: "VIX",
    originCity: "Vitória",
    destinationIata: "EZE",
    destinationCity: "Buenos Aires",
    destinationCountryFlag: "🇦🇷",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 39000,
    maxTargetInboundMiles: 39000,
  },
  {
    originIata: "VIX",
    originCity: "Vitória",
    destinationIata: "LIM",
    destinationCity: "Lima",
    destinationCountryFlag: "🇵🇪",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 45000,
    maxTargetInboundMiles: 45000,
  },
  {
    originIata: "CNF",
    originCity: "Belo Horizonte",
    destinationIata: "LIM",
    destinationCity: "Lima",
    destinationCountryFlag: "🇵🇪",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 48000,
    maxTargetInboundMiles: 48000,
  },
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "EZE",
    destinationCity: "Buenos Aires",
    destinationCountryFlag: "🇦🇷",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 34000,
    maxTargetInboundMiles: 34000,
  },
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "LIM",
    destinationCity: "Lima",
    destinationCountryFlag: "🇵🇪",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 38000,
    maxTargetInboundMiles: 38000,
  },
  {
    originIata: "GIG",
    originCity: "Rio de Janeiro",
    destinationIata: "EZE",
    destinationCity: "Buenos Aires",
    destinationCountryFlag: "🇦🇷",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 35000,
    maxTargetInboundMiles: 35000,
  },
  {
    originIata: "GIG",
    originCity: "Rio de Janeiro",
    destinationIata: "LIM",
    destinationCity: "Lima",
    destinationCountryFlag: "🇵🇪",
    region: "INTERNACIONAL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 40000,
    maxTargetInboundMiles: 40000,
  },
];

export async function runSeed(): Promise<void> {
  await prisma.programConfig.deleteMany({ where: { program: "ECONOMILHA" } });

  for (const prog of DEFAULT_PROGRAMS) {
    await prisma.programConfig.upsert({
      where: { program: prog.program },
      create: prog,
      update: {
        displayName: prog.displayName,
        airlineName: prog.airlineName,
        requiresAuth: prog.requiresAuth,
      },
    });

    const playbook = await loadPlaybook(prog.program);
    await savePlaybook(playbook, false);
  }

  for (const route of STARTER_ROUTES) {
    await prisma.monitoredRoute.upsert({
      where: {
        originIata_destinationIata_cabin: {
          originIata: route.originIata,
          destinationIata: route.destinationIata,
          cabin: route.cabin,
        },
      },
      create: route,
      update: {
        originCity: route.originCity,
        destinationCity: route.destinationCity,
        region: route.region,
        destinationCountryFlag: route.destinationCountryFlag,
        priority: route.priority,
        scanIntervalHours: route.scanIntervalHours,
        active: true,
      },
    });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSeed()
    .then(async () => {
      console.log(`Seed concluido: ${DEFAULT_PROGRAMS.length} programas e ${STARTER_ROUTES.length} rotas.`);
      await prisma.$disconnect();
    })
    .catch(async (err) => {
      console.error("Erro ao rodar seed:", err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
