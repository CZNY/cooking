FROM node:22-bookworm-slim

WORKDIR /app
COPY . .

ENV PORT=8765
EXPOSE 8765

CMD ["node", "server.js"]
