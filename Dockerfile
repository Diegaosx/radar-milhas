FROM mcr.microsoft.com/playwright:v1.51.1-noble

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install

COPY prisma ./prisma
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src
COPY playbooks ./playbooks
RUN npm run build

EXPOSE 3100

CMD ["sh", "-c", "npx prisma db push --skip-generate && node dist/index.js"]
