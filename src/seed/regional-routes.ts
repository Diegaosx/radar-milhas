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

function domesticRoute(
  originIata: string,
  originCity: string,
  destinationIata: string,
  destinationCity: string,
  region: BrazilRegion,
  priority = 2,
  maxTargetMiles = 20000,
): StarterRouteSeed {
  return {
    originIata,
    originCity,
    destinationIata,
    destinationCity,
    destinationCountryFlag: "🇧🇷",
    region,
    cabin: "ECONOMICA",
    priority,
    scanIntervalHours: priority === 1 ? 4 : 6,
    maxTargetOutboundMiles: maxTargetMiles,
    maxTargetInboundMiles: maxTargetMiles,
  };
}

export const STARTER_ROUTES: StarterRouteSeed[] = [
  // Nordeste (todas as 9 capitais)
  domesticRoute("GRU", "São Paulo", "SSA", "Salvador", "NORDESTE", 1, 25000),
  domesticRoute("GRU", "São Paulo", "REC", "Recife", "NORDESTE", 1, 25000),
  domesticRoute("GRU", "São Paulo", "FOR", "Fortaleza", "NORDESTE", 1, 25000),
  domesticRoute("VCP", "Campinas", "MCZ", "Maceió", "NORDESTE", 2, 24000),
  domesticRoute("GRU", "São Paulo", "MCZ", "Maceió", "NORDESTE", 2, 24000),
  domesticRoute("GRU", "São Paulo", "NAT", "Natal", "NORDESTE", 1, 25000),
  domesticRoute("GRU", "São Paulo", "SLZ", "São Luís", "NORDESTE", 2, 26000),
  domesticRoute("GRU", "São Paulo", "JPA", "João Pessoa", "NORDESTE", 2, 25000),
  domesticRoute("GRU", "São Paulo", "THE", "Teresina", "NORDESTE", 2, 26000),
  domesticRoute("GRU", "São Paulo", "AJU", "Aracaju", "NORDESTE", 2, 25000),

  // Norte (todas as 7 capitais)
  domesticRoute("GRU", "São Paulo", "MAO", "Manaus", "NORTE", 1, 28000),
  domesticRoute("BSB", "Brasília", "BEL", "Belém", "NORTE", 2, 22000),
  domesticRoute("GRU", "São Paulo", "BEL", "Belém", "NORTE", 2, 26000),
  domesticRoute("GRU", "São Paulo", "PMW", "Palmas", "NORTE", 2, 22000),
  domesticRoute("GRU", "São Paulo", "PVH", "Porto Velho", "NORTE", 2, 28000),
  domesticRoute("GRU", "São Paulo", "RBR", "Rio Branco", "NORTE", 3, 30000),
  domesticRoute("GRU", "São Paulo", "MCP", "Macapá", "NORTE", 3, 29000),
  domesticRoute("GRU", "São Paulo", "BVB", "Boa Vista", "NORTE", 3, 30000),

  // Sul (todas as 3 capitais + polo turistico Foz do Iguacu)
  domesticRoute("GIG", "Rio de Janeiro", "IGU", "Foz do Iguaçu", "SUL", 1, 25000),
  domesticRoute("GRU", "São Paulo", "FLN", "Florianópolis", "SUL", 1, 15000),
  domesticRoute("GRU", "São Paulo", "POA", "Porto Alegre", "SUL", 2, 18000),
  domesticRoute("GRU", "São Paulo", "CWB", "Curitiba", "SUL", 1, 13000),

  // Centro-Oeste (todas as 4 capitais incluindo DF)
  domesticRoute("GRU", "São Paulo", "BSB", "Brasília", "CENTRO_OESTE", 2, 15000),
  domesticRoute("GRU", "São Paulo", "GYN", "Goiânia", "CENTRO_OESTE", 2, 15000),
  domesticRoute("GRU", "São Paulo", "CGB", "Cuiabá", "CENTRO_OESTE", 2, 20000),
  domesticRoute("GRU", "São Paulo", "CGR", "Campo Grande", "CENTRO_OESTE", 2, 18000),

  // Sudeste — capitais (RJ, BH, Vitoria e retornos/ponte aerea para capital SP)
  domesticRoute("GRU", "São Paulo", "GIG", "Rio de Janeiro", "SUDESTE", 2, 12000),
  domesticRoute("CGH", "São Paulo", "SDU", "Rio de Janeiro", "SUDESTE", 1, 13000),
  domesticRoute("GRU", "São Paulo", "CNF", "Belo Horizonte", "SUDESTE", 1, 13000),
  domesticRoute("GRU", "São Paulo", "VIX", "Vitória", "SUDESTE", 2, 14000),
  domesticRoute("GIG", "Rio de Janeiro", "GRU", "São Paulo", "SUDESTE", 2, 12000),
  domesticRoute("SSA", "Salvador", "GRU", "São Paulo", "SUDESTE", 2, 25000),

  // Intra-estadual de São Paulo (alta procura da capital/Campinas para o interior de SP)
  domesticRoute("GRU", "São Paulo", "RAO", "Ribeirão Preto", "SUDESTE", 1, 12000),
  domesticRoute("CGH", "São Paulo", "RAO", "Ribeirão Preto", "SUDESTE", 2, 12000),
  domesticRoute("VCP", "Campinas", "RAO", "Ribeirão Preto", "SUDESTE", 2, 11000),
  domesticRoute("GRU", "São Paulo", "SJP", "São José do Rio Preto", "SUDESTE", 1, 13000),
  domesticRoute("CGH", "São Paulo", "SJP", "São José do Rio Preto", "SUDESTE", 2, 13000),
  domesticRoute("VCP", "Campinas", "SJP", "São José do Rio Preto", "SUDESTE", 2, 12000),
  domesticRoute("GRU", "São Paulo", "PPB", "Presidente Prudente", "SUDESTE", 1, 14000),
  domesticRoute("VCP", "Campinas", "PPB", "Presidente Prudente", "SUDESTE", 2, 13000),
  domesticRoute("GRU", "São Paulo", "JTC", "Bauru", "SUDESTE", 2, 13000),
  domesticRoute("VCP", "Campinas", "JTC", "Bauru", "SUDESTE", 2, 12000),
  domesticRoute("GRU", "São Paulo", "ARU", "Araçatuba", "SUDESTE", 2, 14000),
  domesticRoute("VCP", "Campinas", "ARU", "Araçatuba", "SUDESTE", 2, 13000),
  domesticRoute("VCP", "Campinas", "MII", "Marília", "SUDESTE", 2, 13000),

  // Internacional (exemplos de referência do cliente mantidos)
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
        originCity: route.originCity,
        destinationCity: route.destinationCity,
        region: route.region,
        destinationCountryFlag: route.destinationCountryFlag,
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
