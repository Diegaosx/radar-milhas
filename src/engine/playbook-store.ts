import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ProgramCode } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import type { SitePlaybook } from "./playbook-types.js";

const PLAYBOOK_FILE_BY_PROGRAM: Record<ProgramCode, string> = {
  SMILES: "smiles.json",
  TUDOAZUL: "tudoazul.json",
  LATAM_PASS: "latam-pass.json",
  ECONOMILHA: "economilha.json",
};

export function resolvePlaybookPath(program: ProgramCode): string {
  return path.resolve(process.cwd(), "playbooks", PLAYBOOK_FILE_BY_PROGRAM[program]);
}

export function computeChecksum(payload: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

export async function loadPlaybook(program: ProgramCode): Promise<SitePlaybook> {
  const filePath = resolvePlaybookPath(program);
  const raw = await fs.readFile(filePath, "utf8");
  const filePlaybook = JSON.parse(raw) as SitePlaybook;

  try {
    const dbRow = await prisma.playbookState.findUnique({ where: { program } });
    if (dbRow?.playbookJson) {
      if (dbRow.version >= filePlaybook.version) {
        return dbRow.playbookJson as unknown as SitePlaybook;
      }

      const checksum = computeChecksum(filePlaybook);
      await prisma.playbookState.update({
        where: { program },
        data: {
          version: filePlaybook.version,
          playbookJson: filePlaybook as unknown as object,
          checksum,
        },
      });
    }
  } catch {
    // Database may not be initialized in standalone CLI/test runs; fall back to local JSON.
  }

  return filePlaybook;
}

export async function savePlaybook(
  playbook: SitePlaybook,
  healed: boolean,
): Promise<SitePlaybook> {
  const updated: SitePlaybook = healed
    ? { ...playbook, version: playbook.version + 1 }
    : playbook;

  const filePath = resolvePlaybookPath(updated.program);
  await fs.writeFile(filePath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");

  const checksum = computeChecksum(updated);
  try {
    await prisma.playbookState.upsert({
      where: { program: updated.program },
      create: {
        program: updated.program,
        version: updated.version,
        playbookJson: updated as unknown as object,
        checksum,
        lastHealedAt: healed ? new Date() : null,
      },
      update: {
        version: updated.version,
        playbookJson: updated as unknown as object,
        checksum,
        ...(healed ? { lastHealedAt: new Date() } : {}),
      },
    });
  } catch {
    // Ignore DB failure if running offline without Postgres
  }

  return updated;
}
