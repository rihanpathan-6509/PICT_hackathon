FROM node:24-alpine
WORKDIR /srv/backend
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --chown=node:node . .
ENV HOST=0.0.0.0
USER node
EXPOSE 4000
CMD ["node", "app/server.js"]
