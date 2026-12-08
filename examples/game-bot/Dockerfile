FROM node:24-bookworm-slim
WORKDIR /bot
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY bot.js ./
USER node
CMD ["node", "bot.js"]
