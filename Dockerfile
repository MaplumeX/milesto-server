FROM node:22-slim

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .
RUN npm run build
RUN npm prune --omit=dev

ENV NODE_ENV=production
ENV DATABASE_URL=

EXPOSE 8787

CMD ["node", "dist/index.js"]
