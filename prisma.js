import { PrismaClient } from "@prisma/client";
export const prisma = new PrismaClient();
export async function disconnectPrisma() {
    await prisma.$disconnect();
}
//# sourceMappingURL=prisma.js.map