FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY --chown=node:node package.json server.mjs mcp-core.mjs app-mcp.mjs ./
COPY --chown=node:node mcp-core ./mcp-core
COPY --chown=node:node dist ./dist

USER node
EXPOSE 8080

CMD ["node", "server.mjs"]
