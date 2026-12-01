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
  {
    program: "ECONOMILHA",
    displayName: "EconoMilha",
    airlineName: "EconoMilha",
    milheiroBrl: 20.0,
    requiresAuth: false,
  },
];

interface StarterRouteSeed {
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

const STARTER_ROUTES: StarterRouteSeed[] = [
  // Nordeste
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "SSA",
    destinationCity: "Salvador",
    destinationCountryFlag: "🇧🇷",
    region: "NORDESTE",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 25000,
    maxTargetInboundMiles: 25000,
  },
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "REC",
    destinationCity: "Recife",
    destinationCountryFlag: "🇧🇷",
    region: "NORDESTE",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 25000,
    maxTargetInboundMiles: 25000,
  },
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "FOR",
    destinationCity: "Fortaleza",
    destinationCountryFlag: "🇧🇷",
    region: "NORDESTE",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 25000,
    maxTargetInboundMiles: 25000,
  },
  {
    originIata: "VCP",
    originCity: "Campinas",
    destinationIata: "MCZ",
    destinationCity: "Maceió",
    destinationCountryFlag: "🇧🇷",
    region: "NORDESTE",
    cabin: "ECONOMICA",
    priority: 2,
    scanIntervalHours: 6,
    maxTargetOutboundMiles: 24000,
    maxTargetInboundMiles: 24000,
  },
  // Norte
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "MAO",
    destinationCity: "Manaus",
    destinationCountryFlag: "🇧🇷",
    region: "NORTE",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 6,
    maxTargetOutboundMiles: 28000,
    maxTargetInboundMiles: 28000,
  },
  {
    originIata: "BSB",
    originCity: "Brasília",
    destinationIata: "BEL",
    destinationCity: "Belém",
    destinationCountryFlag: "🇧🇷",
    region: "NORTE",
    cabin: "ECONOMICA",
    priority: 2,
    scanIntervalHours: 6,
    maxTargetOutboundMiles: 22000,
    maxTargetInboundMiles: 22000,
  },
  // Sul
  {
    originIata: "GIG",
    originCity: "Rio de Janeiro",
    destinationIata: "IGU",
    destinationCity: "Foz do Iguaçu",
    destinationCountryFlag: "🇧🇷",
    region: "SUL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 25000,
    maxTargetInboundMiles: 23000,
  },
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "FLN",
    destinationCity: "Florianópolis",
    destinationCountryFlag: "🇧🇷",
    region: "SUL",
    cabin: "ECONOMICA",
    priority: 1,
    scanIntervalHours: 4,
    maxTargetOutboundMiles: 15000,
    maxTargetInboundMiles: 15000,
  },
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "POA",
    destinationCity: "Porto Alegre",
    destinationCountryFlag: "🇧🇷",
    region: "SUL",
    cabin: "ECONOMICA",
    priority: 2,
    scanIntervalHours: 6,
    maxTargetOutboundMiles: 18000,
    maxTargetInboundMiles: 18000,
  },
  // Centro-Oeste e Sudeste
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "BSB",
    destinationCity: "Brasília",
    destinationCountryFlag: "🇧🇷",
    region: "CENTRO_OESTE",
    cabin: "ECONOMICA",
    priority: 2,
    scanIntervalHours: 6,
    maxTargetOutboundMiles: 15000,
    maxTargetInboundMiles: 15000,
  },
  {
    originIata: "GRU",
    originCity: "São Paulo",
    destinationIata: "GIG",
    destinationCity: "Rio de Janeiro",
    destinationCountryFlag: "🇧🇷",
    region: "SUDESTE",
    cabin: "ECONOMICA",
    priority: 2,
    scanIntervalHours: 6,
    maxTargetOutboundMiles: 12000,
    maxTargetInboundMiles: 12000,
  },
  // Internacional (exemplos de referência do cliente)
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
];

export async function runSeed(): Promise<void> {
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
        region: route.region,
        destinationCountryFlag: route.destinationCountryFlag,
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
