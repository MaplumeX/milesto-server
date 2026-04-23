FROM node:22-alpine

WORKDIR /app

RUN apk add --no-cache python3 make g++

COPY package*.json ./
RUN npm install

COPY . .
RUN npm run build
RUN npm prune --omit=dev

ENV NODE_ENV=production
ENV DATA_DIR=/data

EXPOSE 8787

VOLUME ["/data"]

CMD ["node", "dist/index.js"]
