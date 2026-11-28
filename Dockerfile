FROM node:24-alpine

ENV NODE_ENV=production
WORKDIR /app/backend

# Install dependencies
COPY backend/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# The server also serves the web app from ../frontend
COPY backend/ ./
COPY frontend/ ../frontend/

# Writable folder for the optional S&P 500 list
RUN mkdir -p data && chown node:node data
USER node

EXPOSE 3000

CMD ["node", "server.js"]
